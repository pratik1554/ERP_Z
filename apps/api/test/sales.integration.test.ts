import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';
import { startTestDatabase, type TestDatabase } from '@erp/testing';
import {
  createAppPool,
  createMigrationPool,
  createWorkerPool,
  seedIds,
  withTenantTransaction,
  withTransaction,
} from '@erp/db';
import type { Pool } from 'pg';
import type {
  AuditEvent,
  Customer,
  CustomerArAging,
  Invoice,
  PostCustomerReceiptResponse,
  PostInvoiceResponse,
  PostSalesOrderResponse,
  PostShipmentResponse,
  PostStockEntryResponse,
  SalesOrder,
  Shipment,
  StockBalance,
  StockEntry,
} from '@erp/contracts';
import { AppModule } from '../src/app.module.js';

let database: TestDatabase;
let app: NestFastifyApplication;
let server: FastifyInstance;
let appPool: Pool;
let workerPool: Pool;
let migrationPool: Pool;
let accountantToken: string;
let auditorToken: string;
let otherTenantToken: string;

let salesOrderId: string;
let salesOrderLineIds: string[] = [];
let orderOutboxEventId: string;
let orderAuditEventId: string;
let shipmentId: string;
let shipmentOutboxEventId: string;
let shipmentAuditEventId: string;
let stockOutboxEventId: string;

beforeAll(async () => {
  database = await startTestDatabase();
  process.env.NODE_ENV = 'development';
  process.env.AUTH_MODE = 'development';
  process.env.DEV_AUTH_SECRET = 'integration-test-secret-0123456789abcdef';
  process.env.AUTH_ISSUER = 'http://localhost:3000';
  process.env.AUTH_AUDIENCE = 'erp-api';
  process.env.AUDIT_CHECKPOINT_SECRET = 'integration-checkpoint-secret-0123456789abcdef';
  process.env.DATABASE_URL = database.appUrl;
  process.env.WORKER_DATABASE_URL = database.workerUrl;
  process.env.MIGRATION_DATABASE_URL = database.migrationUrl;

  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter({ logger: false }));
  app.setGlobalPrefix('api/v1');
  await app.init();
  server = app.getHttpAdapter().getInstance();
  await server.ready();

  appPool = createAppPool();
  workerPool = createWorkerPool();
  migrationPool = createMigrationPool();

  accountantToken = await developmentToken('dev-accountant@example.test');
  auditorToken = await developmentToken('dev-auditor@example.test');
  otherTenantToken = await developmentToken('other-admin@example.test');
});

afterAll(async () => {
  await app.close();
  await appPool.end();
  await workerPool.end();
  await migrationPool.end();
  await database.stop();
});

async function developmentToken(email: string): Promise<string> {
  const response = await server.inject({
    method: 'POST',
    url: '/api/v1/auth/dev-token',
    payload: { email },
  });
  expect(response.statusCode).toBe(201);
  return JSON.parse(response.body).accessToken;
}

function get(url: string, token: string) {
  return server.inject({
    method: 'GET',
    url,
    headers: { authorization: `Bearer ${token}` },
  });
}

function post(
  url: string,
  token: string,
  payload?: Record<string, unknown>,
  idempotencyKey?: string,
) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (idempotencyKey !== undefined) {
    headers['idempotency-key'] = idempotencyKey;
  }
  return server.inject({
    method: 'POST',
    url,
    headers,
    ...(payload === undefined ? {} : { payload }),
  });
}

function salesOrderBody(overrides: Record<string, unknown> = {}) {
  return {
    customerId: seedIds.customerA1,
    businessDate: '2026-12-15',
    expectedDate: '2026-12-20',
    currency: 'INR',
    description: 'Finished goods and commissioning',
    lines: [
      {
        itemId: seedIds.itemA1,
        description: 'Steel bearings',
        quantity: '20',
        unitPrice: '12.50',
      },
      {
        itemId: seedIds.itemA2,
        description: 'Hydraulic oil drums',
        quantity: '2',
        unitPrice: '80',
      },
      {
        itemId: null,
        description: 'On-site commissioning',
        quantity: '1',
        unitPrice: '50',
      },
    ],
    ...overrides,
  };
}

describe('sales', () => {
  it('exposes seeded customers with tenant isolation and enforces write roles', async () => {
    const response = await get('/api/v1/sales/customers', auditorToken);
    expect(response.statusCode).toBe(200);
    const customers = JSON.parse(response.body) as Customer[];
    expect(customers.map((customer) => customer.code)).toEqual(['CUS-001', 'CUS-002']);
    expect(customers.every((customer) => customer.paymentTermsDays > 0)).toBe(true);

    const otherCustomers = JSON.parse(
      (await get('/api/v1/sales/customers', otherTenantToken)).body,
    ) as Customer[];
    expect(otherCustomers.map((customer) => customer.id)).toEqual([seedIds.customerB1]);

    const auditorCreate = await post('/api/v1/sales/customers', auditorToken, {
      code: 'AUDIT',
      name: 'Auditor attempt',
      email: null,
      paymentTermsDays: 30,
    });
    expect(auditorCreate.statusCode).toBe(403);
    expect(JSON.parse(auditorCreate.body).code).toBe('ROLE_REQUIRED');

    const createdResponse = await post('/api/v1/sales/customers', accountantToken, {
      code: 'cus-900',
      name: 'Southern Engineering',
      email: 'billing@southern.test',
      paymentTermsDays: 15,
    });
    expect(createdResponse.statusCode).toBe(201);
    const created = JSON.parse(createdResponse.body) as Customer;
    expect(created.code).toBe('CUS-900');
    expect(created.isActive).toBe(true);

    const duplicate = await post('/api/v1/sales/customers', accountantToken, {
      code: 'CUS-900',
      name: 'Duplicate customer',
      email: null,
      paymentTermsDays: 15,
    });
    expect(duplicate.statusCode).toBe(409);
    expect(JSON.parse(duplicate.body).code).toBe('CUSTOMER_EXISTS');
  });

  it('posts opening stock and creates sales orders idempotently with lifecycle controls', async () => {
    const openingStock = await post(
      '/api/v1/inventory/entries',
      accountantToken,
      {
        businessDate: '2026-12-14',
        entryType: 'receipt',
        description: 'Opening stock for sales',
        reference: 'OPEN-SALES',
        lines: [
          {
            itemId: seedIds.itemA1,
            warehouseId: seedIds.warehouseMainA,
            toWarehouseId: null,
            quantity: '40',
            unitCost: '5.50',
            description: 'Bearings',
          },
          {
            itemId: seedIds.itemA2,
            warehouseId: seedIds.warehouseMainA,
            toWarehouseId: null,
            quantity: '5',
            unitCost: '30',
            description: 'Oil drums',
          },
        ],
      },
      'sales-opening-stock',
    );
    expect(openingStock.statusCode).toBe(201);
    stockOutboxEventId = (JSON.parse(openingStock.body) as PostStockEntryResponse).outboxEventId;

    const missingKey = await post('/api/v1/sales/sales-orders', accountantToken, salesOrderBody());
    expect(missingKey.statusCode).toBe(400);
    expect(JSON.parse(missingKey.body).code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const first = await post(
      '/api/v1/sales/sales-orders',
      accountantToken,
      salesOrderBody(),
      'so-1',
    );
    expect(first.statusCode).toBe(201);
    const posted = JSON.parse(first.body) as PostSalesOrderResponse;
    expect(posted.idempotentReplay).toBe(false);
    expect(posted.order.orderNumber).toBe(1);
    expect(posted.order.fiscalYear).toBe(2026);
    expect(posted.order.status).toBe('draft');
    expect(posted.order.totalAmount).toBe('460.000000');
    expect(posted.order.lines.map((line) => line.lineTotal)).toEqual([
      '250.000000',
      '160.000000',
      '50.000000',
    ]);
    expect(posted.order.lines[0]?.shippedQuantity).toBe('0.000000');
    salesOrderId = posted.order.id;
    salesOrderLineIds = posted.order.lines.map((line) => line.id);
    orderOutboxEventId = posted.outboxEventId;
    orderAuditEventId = posted.auditEventId;

    const replay = await post(
      '/api/v1/sales/sales-orders',
      accountantToken,
      salesOrderBody(),
      'so-1',
    );
    expect(replay.statusCode).toBe(201);
    const replayed = JSON.parse(replay.body) as PostSalesOrderResponse;
    expect(replayed.order.id).toBe(salesOrderId);
    expect(replayed.idempotentReplay).toBe(true);

    const conflict = await post(
      '/api/v1/sales/sales-orders',
      accountantToken,
      salesOrderBody({ description: 'Changed order' }),
      'so-1',
    );
    expect(conflict.statusCode).toBe(409);
    expect(JSON.parse(conflict.body).code).toBe('IDEMPOTENCY_CONFLICT');

    const wrongCurrency = await post(
      '/api/v1/sales/sales-orders',
      accountantToken,
      salesOrderBody({ currency: 'USD' }),
      'so-usd',
    );
    expect(wrongCurrency.statusCode).toBe(422);
    expect(JSON.parse(wrongCurrency.body).code).toBe('INVALID_CURRENCY');

    const invalidDate = await post(
      '/api/v1/sales/sales-orders',
      accountantToken,
      salesOrderBody({ expectedDate: '2026-12-01' }),
      'so-bad-date',
    );
    expect(invalidDate.statusCode).toBe(400);
    expect(JSON.parse(invalidDate.body).code).toBe('VALIDATION_FAILED');

    const foreignCustomer = await post(
      '/api/v1/sales/sales-orders',
      accountantToken,
      salesOrderBody({ customerId: seedIds.customerB1 }),
      'so-foreign-customer',
    );
    expect(foreignCustomer.statusCode).toBe(404);
    expect(JSON.parse(foreignCustomer.body).code).toBe('CUSTOMER_NOT_FOUND');

    const shipDraft = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/shipments`,
      accountantToken,
      {
        businessDate: '2026-12-16',
        notes: 'Before approval',
        lines: [
          { orderLineId: salesOrderLineIds[0], quantity: '1', warehouseId: seedIds.warehouseMainA },
        ],
      },
      'shipment-draft',
    );
    expect(shipDraft.statusCode).toBe(422);
    expect(JSON.parse(shipDraft.body).code).toBe('SALES_ORDER_NOT_APPROVED');

    const auditorApprove = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/approve`,
      auditorToken,
    );
    expect(auditorApprove.statusCode).toBe(403);
    expect(JSON.parse(auditorApprove.body).code).toBe('ROLE_REQUIRED');

    await migrationPool.query('UPDATE platform.tenants SET approval_threshold=0 WHERE id=$1',[seedIds.tenantA]);
    const selfApproval=await post(`/api/v1/sales/sales-orders/${salesOrderId}/approve`,accountantToken);
    expect(JSON.parse(selfApproval.body).code).toBe('SECOND_APPROVER_REQUIRED');
    await migrationPool.query('UPDATE platform.tenants SET approval_threshold=NULL WHERE id=$1',[seedIds.tenantA]);
    const approvedResponse = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/approve`,
      accountantToken,
    );
    expect(approvedResponse.statusCode).toBe(200);
    const approved = JSON.parse(approvedResponse.body) as SalesOrder;
    expect(approved.status).toBe('approved');
    expect(approved.approvedBy).toBe(seedIds.accountant);
    expect(approved.approvedAt).not.toBeNull();

    const approveAgain = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/approve`,
      accountantToken,
    );
    expect(approveAgain.statusCode).toBe(409);
    expect(JSON.parse(approveAgain.body).code).toBe('SALES_ORDER_NOT_DRAFT');
  });

  it('ships partially and fully, posts stock issues, and prevents invalid or excess shipments', async () => {
    const firstBody = {
      businessDate: '2026-12-16',
      notes: 'First shipment',
      lines: [
        { orderLineId: salesOrderLineIds[0], quantity: '8', warehouseId: seedIds.warehouseMainA },
        { orderLineId: salesOrderLineIds[1], quantity: '2', warehouseId: seedIds.warehouseMainA },
      ],
    };
    const first = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/shipments`,
      accountantToken,
      firstBody,
      'shipment-1',
    );
    expect(first.statusCode).toBe(201);
    const posted = JSON.parse(first.body) as PostShipmentResponse;
    expect(posted.idempotentReplay).toBe(false);
    expect(posted.orderStatus).toBe('partially_shipped');
    expect(posted.shipment.shipmentNumber).toBe(1);
    expect(posted.shipment.lines).toHaveLength(2);
    expect(posted.shipment.lines[0]?.unitPrice).toBe('12.500000');
    expect(posted.shipment.lines[1]?.unitPrice).toBe('80.000000');
    shipmentId = posted.shipment.id;
    shipmentAuditEventId = posted.auditEventId;
    shipmentOutboxEventId = posted.outboxEventId;

    const replay = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/shipments`,
      accountantToken,
      firstBody,
      'shipment-1',
    );
    expect(replay.statusCode).toBe(201);
    const replayed = JSON.parse(replay.body) as PostShipmentResponse;
    expect(replayed.shipment.id).toBe(shipmentId);
    expect(replayed.idempotentReplay).toBe(true);

    const conflict = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/shipments`,
      accountantToken,
      { ...firstBody, notes: 'Changed shipment' },
      'shipment-1',
    );
    expect(conflict.statusCode).toBe(409);
    expect(JSON.parse(conflict.body).code).toBe('IDEMPOTENCY_CONFLICT');

    const partialOrder = JSON.parse(
      (await get(`/api/v1/sales/sales-orders/${salesOrderId}`, auditorToken)).body,
    ) as SalesOrder;
    expect(partialOrder.status).toBe('partially_shipped');
    expect(partialOrder.lines[0]?.shippedQuantity).toBe('8.000000');
    expect(partialOrder.lines[0]?.remainingQuantity).toBe('12.000000');
    expect(partialOrder.lines[1]?.remainingQuantity).toBe('0.000000');
    expect(partialOrder.lines[2]?.remainingQuantity).toBe('1.000000');

    const overShipment = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/shipments`,
      accountantToken,
      {
        businessDate: '2026-12-16',
        notes: 'Too many',
        lines: [
          { orderLineId: salesOrderLineIds[0], quantity: '13', warehouseId: seedIds.warehouseMainA },
        ],
      },
      'shipment-over',
    );
    expect(overShipment.statusCode).toBe(422);
    expect(JSON.parse(overShipment.body).code).toBe('OVER_SHIPMENT');

    const duplicateLine = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/shipments`,
      accountantToken,
      {
        businessDate: '2026-12-16',
        notes: 'Duplicate lines',
        lines: [
          { orderLineId: salesOrderLineIds[0], quantity: '1', warehouseId: seedIds.warehouseMainA },
          { orderLineId: salesOrderLineIds[0], quantity: '1', warehouseId: seedIds.warehouseMainA },
        ],
      },
      'shipment-duplicate-line',
    );
    expect(duplicateLine.statusCode).toBe(400);
    expect(JSON.parse(duplicateLine.body).code).toBe('VALIDATION_FAILED');

    const badWarehouse = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/shipments`,
      accountantToken,
      {
        businessDate: '2026-12-16',
        notes: 'Unknown warehouse',
        lines: [
          {
            orderLineId: salesOrderLineIds[0],
            quantity: '1',
            warehouseId: '01900000-0000-7000-8000-000000009999',
          },
        ],
      },
      'shipment-bad-warehouse',
    );
    expect(badWarehouse.statusCode).toBe(422);
    expect(JSON.parse(badWarehouse.body).code).toBe('INVALID_WAREHOUSE');

    const warehouseForService = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/shipments`,
      accountantToken,
      {
        businessDate: '2026-12-16',
        notes: 'Service has no stock',
        lines: [
          {
            orderLineId: salesOrderLineIds[2],
            quantity: '1',
            warehouseId: seedIds.warehouseMainA,
          },
        ],
      },
      'shipment-service-warehouse',
    );
    expect(warehouseForService.statusCode).toBe(422);
    expect(JSON.parse(warehouseForService.body).code).toBe('INVALID_SHIPMENT_LINES');

    const afterFailures = JSON.parse(
      (await get(`/api/v1/sales/sales-orders/${salesOrderId}`, auditorToken)).body,
    ) as SalesOrder;
    expect(afterFailures.lines[0]?.shippedQuantity).toBe('8.000000');

    const finalShipment = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/shipments`,
      accountantToken,
      {
        businessDate: '2026-12-17',
        notes: 'Final goods and service',
        lines: [
          { orderLineId: salesOrderLineIds[0], quantity: '12', warehouseId: seedIds.warehouseMainA },
          { orderLineId: salesOrderLineIds[2], quantity: '1', warehouseId: null },
        ],
      },
      'shipment-2',
    );
    expect(finalShipment.statusCode).toBe(201);
    const completed = JSON.parse(finalShipment.body) as PostShipmentResponse;
    expect(completed.orderStatus).toBe('shipped');
    expect(completed.shipment.shipmentNumber).toBe(2);
    expect(completed.shipment.lines[1]?.warehouseId).toBeNull();

    const completedOrder = JSON.parse(
      (await get(`/api/v1/sales/sales-orders/${salesOrderId}`, auditorToken)).body,
    ) as SalesOrder;
    expect(completedOrder.status).toBe('shipped');
    expect(completedOrder.lines[0]?.remainingQuantity).toBe('0.000000');

    const balances = JSON.parse(
      (await get('/api/v1/inventory/balances', auditorToken)).body,
    ) as StockBalance[];
    expect(
      balances.find(
        (balance) => balance.itemId === seedIds.itemA1 && balance.warehouseId === seedIds.warehouseMainA,
      )?.quantity,
    ).toBe('20.000000');
    expect(
      balances.find(
        (balance) => balance.itemId === seedIds.itemA2 && balance.warehouseId === seedIds.warehouseMainA,
      )?.quantity,
    ).toBe('3.000000');

    const entries = JSON.parse(
      (await get('/api/v1/inventory/entries', auditorToken)).body,
    ) as StockEntry[];
    expect(entries.filter((entry) => entry.reference?.startsWith('SO-2026-'))).toHaveLength(2);
    const issueEntries = entries.filter((entry) => entry.entryType === 'issue');
    expect(issueEntries).toHaveLength(2);
    expect(issueEntries.every((entry) => entry.journalEntryId)).toBe(true);
    expect(issueEntries.flatMap((entry) => entry.lines.map((line) => line.lineValue)).sort())
      .toEqual(['-44.000000', '-60.000000', '-66.000000']);
    const costs = await migrationPool.query(
      `SELECT a.code, sum(l.debit - l.credit)::text AS net
       FROM finance.journal_lines l JOIN finance.accounts a ON a.id = l.account_id
       WHERE l.entry_id = ANY($1::uuid[]) GROUP BY a.code ORDER BY a.code`,
      [issueEntries.map((entry) => entry.journalEntryId)],
    );
    expect(costs.rows).toEqual([{ code: '1200', net: '-170.000000' }, { code: '5000', net: '170.000000' }]);
    expect(issueEntries.flatMap((entry) => entry.lines).every((line) => line.quantity.startsWith('-'))).toBe(true);

    const shipments = JSON.parse(
      (await get('/api/v1/sales/shipments', auditorToken)).body,
    ) as Shipment[];
    expect(shipments.map((shipment) => shipment.shipmentNumber)).toEqual([2, 1]);
    expect(shipments[1]?.id).toBe(shipmentId);

    const shipAgain = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/shipments`,
      accountantToken,
      {
        businessDate: '2026-12-17',
        notes: 'Extra shipment',
        lines: [
          { orderLineId: salesOrderLineIds[0], quantity: '1', warehouseId: seedIds.warehouseMainA },
        ],
      },
      'shipment-3',
    );
    expect(shipAgain.statusCode).toBe(409);
    expect(JSON.parse(shipAgain.body).code).toBe('SALES_ORDER_NOT_SHIPPABLE');
  });

  it('rolls back insufficient-stock shipments without consuming order or stock changes', async () => {
    const created = await post(
      '/api/v1/sales/sales-orders',
      accountantToken,
      salesOrderBody({
        description: 'Order exceeding available stock',
        lines: [
          {
            itemId: seedIds.itemA1,
            description: 'Bearings beyond stock',
            quantity: '50',
            unitPrice: '12.50',
          },
        ],
      }),
      'so-insufficient-stock',
    );
    expect(created.statusCode).toBe(201);
    const order = (JSON.parse(created.body) as PostSalesOrderResponse).order;
    expect(order.orderNumber).toBe(2);
    expect((await post(`/api/v1/sales/sales-orders/${order.id}/approve`, accountantToken)).statusCode).toBe(200);

    const shipment = await post(
      `/api/v1/sales/sales-orders/${order.id}/shipments`,
      accountantToken,
      {
        businessDate: '2026-12-18',
        notes: 'Insufficient stock',
        lines: [
          {
            orderLineId: order.lines[0]?.id,
            quantity: '50',
            warehouseId: seedIds.warehouseMainA,
          },
        ],
      },
      'shipment-insufficient-stock',
    );
    expect(shipment.statusCode).toBe(422);
    expect(JSON.parse(shipment.body).code).toBe('INSUFFICIENT_STOCK');

    const wrongOrderLine = await post(
      `/api/v1/sales/sales-orders/${order.id}/shipments`,
      accountantToken,
      {
        businessDate: '2026-12-18',
        notes: 'Line belongs to another order',
        lines: [
          {
            orderLineId: salesOrderLineIds[0],
            quantity: '1',
            warehouseId: seedIds.warehouseMainA,
          },
        ],
      },
      'shipment-wrong-order-line',
    );
    expect(wrongOrderLine.statusCode).toBe(422);
    expect(JSON.parse(wrongOrderLine.body).code).toBe('INVALID_SHIPMENT_LINES');

    const unchanged = JSON.parse(
      (await get(`/api/v1/sales/sales-orders/${order.id}`, auditorToken)).body,
    ) as SalesOrder;
    expect(unchanged.status).toBe('approved');
    expect(unchanged.lines[0]?.shippedQuantity).toBe('0.000000');
    const balances = JSON.parse(
      (await get('/api/v1/inventory/balances', auditorToken)).body,
    ) as StockBalance[];
    expect(
      balances.find(
        (balance) => balance.itemId === seedIds.itemA1 && balance.warehouseId === seedIds.warehouseMainA,
      )?.quantity,
    ).toBe('20.000000');

    const shipments = JSON.parse(
      (await get('/api/v1/sales/shipments', auditorToken)).body,
    ) as Shipment[];
    expect(shipments).toHaveLength(2);
  });

  it('cancels open sales orders and enforces cross-tenant isolation and append-only permissions', async () => {
    const created = await post(
      '/api/v1/sales/sales-orders',
      accountantToken,
      salesOrderBody({
        description: 'Order to cancel',
        lines: [
          { itemId: null, description: 'Cancelled service', quantity: '1', unitPrice: '25' },
        ],
      }),
      'so-cancel',
    );
    expect(created.statusCode).toBe(201);
    const orderId = (JSON.parse(created.body) as PostSalesOrderResponse).order.id;

    const shortReason = await post(
      `/api/v1/sales/sales-orders/${orderId}/cancel`,
      accountantToken,
      { reason: 'x' },
    );
    expect(shortReason.statusCode).toBe(400);
    expect(JSON.parse(shortReason.body).code).toBe('VALIDATION_FAILED');

    const cancelledResponse = await post(
      `/api/v1/sales/sales-orders/${orderId}/cancel`,
      accountantToken,
      { reason: 'Customer withdrew the order' },
    );
    expect(cancelledResponse.statusCode).toBe(200);
    const cancelled = JSON.parse(cancelledResponse.body) as SalesOrder;
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelReason).toBe('Customer withdrew the order');
    expect(cancelled.cancelledBy).toBe(seedIds.accountant);
    expect(cancelled.cancelledAt).not.toBeNull();

    const approveCancelled = await post(
      `/api/v1/sales/sales-orders/${orderId}/approve`,
      accountantToken,
    );
    expect(approveCancelled.statusCode).toBe(409);
    expect(JSON.parse(approveCancelled.body).code).toBe('SALES_ORDER_NOT_DRAFT');

    const cancelAgain = await post(
      `/api/v1/sales/sales-orders/${orderId}/cancel`,
      accountantToken,
      { reason: 'Repeated cancellation' },
    );
    expect(cancelAgain.statusCode).toBe(409);
    expect(JSON.parse(cancelAgain.body).code).toBe('SALES_ORDER_NOT_CANCELLABLE');

    const cancelShipped = await post(
      `/api/v1/sales/sales-orders/${salesOrderId}/cancel`,
      accountantToken,
      { reason: 'Shipped orders are immutable' },
    );
    expect(cancelShipped.statusCode).toBe(409);
    expect(JSON.parse(cancelShipped.body).code).toBe('SALES_ORDER_NOT_CANCELLABLE');

    expect((await get(`/api/v1/sales/sales-orders/${salesOrderId}`, otherTenantToken)).statusCode).toBe(404);
    expect(JSON.parse((await get('/api/v1/sales/sales-orders', otherTenantToken)).body)).toEqual([]);
    expect(JSON.parse((await get('/api/v1/sales/shipments', otherTenantToken)).body)).toEqual([]);

    const crossTenantCreate = await post(
      '/api/v1/sales/sales-orders',
      otherTenantToken,
      salesOrderBody({ customerId: seedIds.customerA1 }),
      'so-other-tenant',
    );
    expect(crossTenantCreate.statusCode).toBe(404);
    expect(JSON.parse(crossTenantCreate.body).code).toBe('CUSTOMER_NOT_FOUND');

    const crossTenantApprove = await post(
      `/api/v1/sales/sales-orders/${orderId}/approve`,
      otherTenantToken,
    );
    expect(crossTenantApprove.statusCode).toBe(404);
    expect(JSON.parse(crossTenantApprove.body).code).toBe('SALES_ORDER_NOT_FOUND');

    await withTenantTransaction(appPool, seedIds.tenantB, async (client) => {
      const orders = await client.query('SELECT id FROM sales.sales_orders WHERE id = $1', [salesOrderId]);
      expect(orders.rows).toHaveLength(0);
      const customers = await client.query('SELECT id FROM sales.customers WHERE id = $1', [seedIds.customerA1]);
      expect(customers.rows).toHaveLength(0);
    });

    await expect(
      withTenantTransaction(appPool, seedIds.tenantA, async (client) => {
        await client.query('UPDATE sales.sales_orders SET description = $1 WHERE id = $2', ['forbidden', salesOrderId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(appPool, seedIds.tenantA, async (client) => {
        await client.query('DELETE FROM sales.shipment_lines WHERE shipment_id = $1', [shipmentId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('serializes concurrent duplicate order and shipment submissions into one posting', async () => {
    const body = salesOrderBody({
      description: 'Concurrent sale',
      lines: [
        {
          itemId: seedIds.itemA1,
          description: 'Concurrent bearings',
          quantity: '2',
          unitPrice: '12.50',
        },
      ],
    });
    const [left, right] = await Promise.all([
      post('/api/v1/sales/sales-orders', accountantToken, body, 'so-concurrent'),
      post('/api/v1/sales/sales-orders', accountantToken, body, 'so-concurrent'),
    ]);
    expect(left.statusCode).toBe(201);
    expect(right.statusCode).toBe(201);
    const leftOrder = JSON.parse(left.body) as PostSalesOrderResponse;
    const rightOrder = JSON.parse(right.body) as PostSalesOrderResponse;
    expect(leftOrder.order.id).toBe(rightOrder.order.id);
    expect(leftOrder.idempotentReplay || rightOrder.idempotentReplay).toBe(true);

    const orderId = leftOrder.order.id;
    const orderLineId = leftOrder.order.lines[0]?.id;
    expect((await post(`/api/v1/sales/sales-orders/${orderId}/approve`, accountantToken)).statusCode).toBe(200);
    const shipmentBody = {
      businessDate: '2026-12-18',
      notes: 'Concurrent shipment',
      lines: [
        { orderLineId, quantity: '2', warehouseId: seedIds.warehouseMainA },
      ],
    };
    const [firstShipment, secondShipment] = await Promise.all([
      post(`/api/v1/sales/sales-orders/${orderId}/shipments`, accountantToken, shipmentBody, 'shipment-concurrent'),
      post(`/api/v1/sales/sales-orders/${orderId}/shipments`, accountantToken, shipmentBody, 'shipment-concurrent'),
    ]);
    expect(firstShipment.statusCode).toBe(201);
    expect(secondShipment.statusCode).toBe(201);
    const firstPosted = JSON.parse(firstShipment.body) as PostShipmentResponse;
    const secondPosted = JSON.parse(secondShipment.body) as PostShipmentResponse;
    expect(firstPosted.shipment.id).toBe(secondPosted.shipment.id);
    expect(firstPosted.idempotentReplay || secondPosted.idempotentReplay).toBe(true);

    const completed = JSON.parse(
      (await get(`/api/v1/sales/sales-orders/${orderId}`, auditorToken)).body,
    ) as SalesOrder;
    expect(completed.status).toBe('shipped');
    expect(completed.lines[0]?.shippedQuantity).toBe('2.000000');
    const balances = JSON.parse(
      (await get('/api/v1/inventory/balances', auditorToken)).body,
    ) as StockBalance[];
    expect(
      balances.find(
        (balance) => balance.itemId === seedIds.itemA1 && balance.warehouseId === seedIds.warehouseMainA,
      )?.quantity,
    ).toBe('18.000000');
    const shipments = JSON.parse(
      (await get('/api/v1/sales/shipments', auditorToken)).body,
    ) as Shipment[];
    expect(shipments.filter((shipment) => shipment.orderId === orderId)).toHaveLength(1);
  });

  it('invoices shipments, posts customer receipts and AR aging, and reverses cancelled invoices', async () => {
    const missingKey = await post('/api/v1/sales/invoices', accountantToken, {
      shipmentId,
      businessDate: '2026-12-17',
      dueDate: null,
    });
    expect(missingKey.statusCode).toBe(400);
    expect(JSON.parse(missingKey.body).code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const auditorInvoice = await post('/api/v1/sales/invoices', auditorToken, {
      shipmentId,
      businessDate: '2026-12-17',
      dueDate: null,
    }, 'invoice-auditor');
    expect(auditorInvoice.statusCode).toBe(403);
    expect(JSON.parse(auditorInvoice.body).code).toBe('ROLE_REQUIRED');

    const crossTenantInvoice = await post('/api/v1/sales/invoices', otherTenantToken, {
      shipmentId,
      businessDate: '2026-12-17',
      dueDate: null,
    }, 'invoice-cross-tenant');
    expect(crossTenantInvoice.statusCode).toBe(404);
    expect(JSON.parse(crossTenantInvoice.body).code).toBe('SHIPMENT_NOT_FOUND');

    const invoiceBody = {
      shipmentId,
      businessDate: '2026-12-17',
      dueDate: null,
    };
    const setLimit = (amount: string | null) => migrationPool.query(
      'UPDATE sales.customers SET credit_limit=$1 WHERE id=$2', [amount,seedIds.customerA1]);
    await setLimit('259.99');
    const denied = await post('/api/v1/sales/invoices', accountantToken, invoiceBody, 'invoice-1');
    expect(JSON.parse(denied.body).code).toBe('CREDIT_LIMIT_EXCEEDED');
    await setLimit('260');
    const firstInvoice = await post('/api/v1/sales/invoices', accountantToken, invoiceBody, 'invoice-1');
    await setLimit(null);
    expect(firstInvoice.statusCode).toBe(201);
    const postedInvoice = JSON.parse(firstInvoice.body) as PostInvoiceResponse;
    expect(postedInvoice.idempotentReplay).toBe(false);
    expect(postedInvoice.invoice.invoiceNumber).toBe(1);
    expect(postedInvoice.invoice.fiscalYear).toBe(2026);
    expect(postedInvoice.invoice.status).toBe('posted');
    expect(postedInvoice.invoice.totalAmount).toBe('260.000000');
    expect(postedInvoice.invoice.amountPaid).toBe('0.000000');
    expect(postedInvoice.invoice.amountOutstanding).toBe('260.000000');
    const openInvoices = async (offset: number) => JSON.parse((await get(
      '/api/v1/sales/invoices?limit=1&outstanding=yes&search=2026-1&offset='+offset, auditorToken)).body);
    expect(await openInvoices(0)).toMatchObject([{id:postedInvoice.invoice.id}]);
    expect(await openInvoices(1)).toEqual([]);
    expect(postedInvoice.invoice.dueDate).toBe('2027-01-16');
    expect(postedInvoice.invoice.lines).toHaveLength(2);
    expect(postedInvoice.invoice.lines.map((line) => line.lineTotal)).toEqual([
      '100.000000',
      '160.000000',
    ]);
    const invoiceId = postedInvoice.invoice.id;

    const invoiceReplay = await post('/api/v1/sales/invoices', accountantToken, invoiceBody, 'invoice-1');
    expect(invoiceReplay.statusCode).toBe(201);
    const replayedInvoice = JSON.parse(invoiceReplay.body) as PostInvoiceResponse;
    expect(replayedInvoice.invoice.id).toBe(invoiceId);
    expect(replayedInvoice.idempotentReplay).toBe(true);

    const duplicateInvoice = await post(
      '/api/v1/sales/invoices',
      accountantToken,
      invoiceBody,
      'invoice-1-duplicate',
    );
    expect(duplicateInvoice.statusCode).toBe(409);
    expect(JSON.parse(duplicateInvoice.body).code).toBe('SHIPMENT_ALREADY_INVOICED');

    const invoiceJournal = await migrationPool.query(
      `SELECT a.code, sum(l.debit - l.credit)::text AS net
       FROM finance.journal_lines l
       JOIN finance.accounts a ON a.id = l.account_id
       WHERE l.entry_id = $1
       GROUP BY a.code ORDER BY a.code`,
      [postedInvoice.invoice.journalEntryId],
    );
    expect(invoiceJournal.rows.map((row) => [row.code, Number(row.net)])).toEqual([
      ['1100', 260],
      ['4000', -260],
    ]);

    const receiptBody = {
      invoiceId,
      businessDate: '2026-12-18',
      accountId: seedIds.cashA,
      amount: '100.00',
      reference: 'PAY-001',
    };
    const firstReceipt = await post(
      '/api/v1/sales/customer-receipts',
      accountantToken,
      receiptBody,
      'receipt-1',
    );
    expect(firstReceipt.statusCode).toBe(201);
    const postedReceipt = JSON.parse(firstReceipt.body) as PostCustomerReceiptResponse;
    expect(postedReceipt.receipt.amount).toBe('100.000000');
    expect(postedReceipt.invoiceOutstandingAmount).toBe('160.000000');

    const receiptReplay = await post(
      '/api/v1/sales/customer-receipts',
      accountantToken,
      receiptBody,
      'receipt-1',
    );
    expect(receiptReplay.statusCode).toBe(201);
    const replayedReceipt = JSON.parse(receiptReplay.body) as PostCustomerReceiptResponse;
    expect(replayedReceipt.receipt.id).toBe(postedReceipt.receipt.id);
    expect(replayedReceipt.idempotentReplay).toBe(true);

    const overpayment = await post('/api/v1/sales/customer-receipts', accountantToken, {
      ...receiptBody,
      amount: '200',
    }, 'receipt-overpayment');
    expect(overpayment.statusCode).toBe(422);
    expect(JSON.parse(overpayment.body).code).toBe('RECEIPT_OVERPAYMENT');

    const wrongAccount = await post('/api/v1/sales/customer-receipts', accountantToken, {
      ...receiptBody,
      accountId: seedIds.revenueA,
      amount: '10',
    }, 'receipt-wrong-account');
    expect(wrongAccount.statusCode).toBe(422);
    expect(JSON.parse(wrongAccount.body).code).toBe('INVALID_ACCOUNT');

    const cancelWithReceipts = await post(
      `/api/v1/sales/invoices/${invoiceId}/cancel`,
      accountantToken,
      { businessDate: '2026-12-18', reason: 'Customer paid already' },
    );
    expect(cancelWithReceipts.statusCode).toBe(409);
    expect(JSON.parse(cancelWithReceipts.body).code).toBe('INVOICE_HAS_RECEIPTS');

    const aging = JSON.parse(
      (await get('/api/v1/sales/ar-aging?asOf=2026-12-20', accountantToken)).body,
    ) as CustomerArAging[];
    expect(aging).toHaveLength(1);
    expect(aging[0]).toMatchObject({
      customerId: seedIds.customerA1,
      customerCode: 'CUS-001',
      currentAmount: '160.000000',
      totalOutstanding: '160.000000',
    });

    const secondReceipt = await post('/api/v1/sales/customer-receipts', accountantToken, {
      ...receiptBody,
      amount: '160.00',
      reference: 'PAY-002',
    }, 'receipt-2');
    expect(secondReceipt.statusCode).toBe(201);
    const postedSecondReceipt = JSON.parse(secondReceipt.body) as PostCustomerReceiptResponse;
    expect(postedSecondReceipt.invoiceOutstandingAmount).toBe('0.000000');

    const settledAging = JSON.parse(
      (await get('/api/v1/sales/ar-aging?asOf=2026-12-20', accountantToken)).body,
    ) as CustomerArAging[];
    expect(settledAging).toEqual([]);

    const netJournal = await migrationPool.query(
      `SELECT a.code, sum(l.debit - l.credit)::text AS net
       FROM finance.journal_lines l
       JOIN finance.accounts a ON a.id = l.account_id
       WHERE l.entry_id = ANY($1::uuid[])
       GROUP BY a.code ORDER BY a.code`,
      [[
        postedInvoice.invoice.journalEntryId,
        postedReceipt.receipt.journalEntryId,
        postedSecondReceipt.receipt.journalEntryId,
      ]],
    );
    expect(netJournal.rows.map((row) => [row.code, Number(row.net)])).toEqual([
      ['1000', 260],
      ['1100', 0],
      ['4000', -260],
    ]);

    const listedInvoice = JSON.parse(
      (await get(`/api/v1/sales/invoices/${invoiceId}`, auditorToken)).body,
    ) as Invoice;
    expect(listedInvoice.amountPaid).toBe('260.000000');
    expect(listedInvoice.amountOutstanding).toBe('0.000000');
    expect(await openInvoices(0)).toEqual([]);

    // A service-line order gives a second shipment for cancellation tests.
    const serviceOrder = await post('/api/v1/sales/sales-orders', accountantToken, {
      customerId: seedIds.customerA1,
      businessDate: '2026-12-15',
      expectedDate: null,
      currency: 'INR',
      description: 'Commissioning service',
      lines: [
        {
          itemId: null,
          description: 'On-site commissioning',
          quantity: '1',
          unitPrice: '40',
        },
      ],
    }, 'invoice-service-order');
    expect(serviceOrder.statusCode).toBe(201);
    const serviceOrderPosted = JSON.parse(serviceOrder.body) as PostSalesOrderResponse;
    const serviceApprove = await post(
      `/api/v1/sales/sales-orders/${serviceOrderPosted.order.id}/approve`,
      accountantToken,
    );
    expect(serviceApprove.statusCode).toBe(200);
    const serviceShipment = await post(
      `/api/v1/sales/sales-orders/${serviceOrderPosted.order.id}/shipments`,
      accountantToken,
      {
        businessDate: '2026-12-16',
        notes: 'Service completed',
        lines: [
          {
            orderLineId: serviceOrderPosted.order.lines[0]?.id,
            quantity: '1',
            warehouseId: null,
          },
        ],
      },
      'invoice-service-shipment',
    );
    expect(serviceShipment.statusCode).toBe(201);
    const serviceShipmentId = (JSON.parse(serviceShipment.body) as PostShipmentResponse).shipment.id;

    const closedPeriod = await post('/api/v1/sales/invoices', accountantToken, {
      shipmentId: serviceShipmentId,
      businessDate: '2025-06-15',
      dueDate: null,
    }, 'invoice-closed-period');
    expect(closedPeriod.statusCode).toBe(422);
    expect(JSON.parse(closedPeriod.body).code).toBe('CLOSED_PERIOD');

    const serviceInvoice = await post('/api/v1/sales/invoices', accountantToken, {
      shipmentId: serviceShipmentId,
      businessDate: '2026-12-17',
      dueDate: null,
    }, 'invoice-closed-period');
    expect(serviceInvoice.statusCode).toBe(201);
    const postedServiceInvoice = JSON.parse(serviceInvoice.body) as PostInvoiceResponse;
    expect(postedServiceInvoice.invoice.invoiceNumber).toBe(2);
    expect(postedServiceInvoice.invoice.totalAmount).toBe('40.000000');

    const cancelled = await post(
      `/api/v1/sales/invoices/${postedServiceInvoice.invoice.id}/cancel`,
      accountantToken,
      { businessDate: '2026-12-18', reason: 'Issued in error' },
    );
    expect(cancelled.statusCode).toBe(200);
    const cancelledInvoice = JSON.parse(cancelled.body) as Invoice;
    expect(cancelledInvoice.status).toBe('cancelled');
    expect(cancelledInvoice.reversalJournalEntryId).not.toBeNull();
    expect(cancelledInvoice.amountOutstanding).toBe('0.000000');

    const reversalNet = await migrationPool.query(
      `SELECT a.code, sum(l.debit - l.credit)::text AS net
       FROM finance.journal_lines l
       JOIN finance.accounts a ON a.id = l.account_id
       WHERE l.entry_id = ANY($1::uuid[])
       GROUP BY a.code ORDER BY a.code`,
      [[
        postedServiceInvoice.invoice.journalEntryId,
        cancelledInvoice.reversalJournalEntryId,
      ]],
    );
    expect(reversalNet.rows.map((row) => row.code)).toEqual(['1100', '4000']);
    expect(reversalNet.rows.every((row) => Number(row.net) === 0)).toBe(true);

    const cancelAgain = await post(
      `/api/v1/sales/invoices/${postedServiceInvoice.invoice.id}/cancel`,
      accountantToken,
      { businessDate: '2026-12-18', reason: 'Cancel twice' },
    );
    expect(cancelAgain.statusCode).toBe(409);
    expect(JSON.parse(cancelAgain.body).code).toBe('INVOICE_NOT_CANCELLABLE');

    const reinvoiced = await post('/api/v1/sales/invoices', accountantToken, {
      shipmentId: serviceShipmentId,
      businessDate: '2026-12-17',
      dueDate: null,
    }, 'invoice-service-reissue');
    expect(reinvoiced.statusCode).toBe(201);
    const postedReinvoiced = JSON.parse(reinvoiced.body) as PostInvoiceResponse;
    expect(postedReinvoiced.invoice.invoiceNumber).toBe(3);
    expect(postedReinvoiced.invoice.status).toBe('posted');

    const invoiceAudit = JSON.parse(
      (await get('/api/v1/audit-events?action=sales.invoice&limit=100', auditorToken)).body,
    ) as AuditEvent[];
    expect(invoiceAudit.map((event) => event.action)).toContain('sales.invoice.posted');
    expect(invoiceAudit.map((event) => event.action)).toContain('sales.invoice.cancelled');
    const receiptAudit = JSON.parse(
      (await get('/api/v1/audit-events?action=sales.customer_receipt&limit=100', auditorToken)).body,
    ) as AuditEvent[];
    expect(receiptAudit.map((event) => event.action)).toContain('sales.customer_receipt.posted');
  });

  it('restores original shipment cost and recognizes a refund for a settled sale', async () => {
    const list = await get('/api/v1/adjustments/sources?side=sales', auditorToken);
    expect(list.statusCode, list.body).toBe(200);
    const source = JSON.parse(list.body).find((s: { sourceId: string; lineNumber: number }) =>
      s.sourceId === shipmentId && s.lineNumber === 1);
    const body = { kind: 'sales_return', sourceLineId: source.sourceLineId, invoiceId: source.invoiceId,
      reason: 'Damaged packaging', quantity: '2', amount: null, businessDate: '2026-12-27' };
    const url = '/api/v1/adjustments';
    expect((await post(url, auditorToken, body, 'denied')).statusCode).toBe(403);
    expect((await post(url, otherTenantToken, body, 'elsewhere')).statusCode).toBe(404);
    const result = await post(url, accountantToken, body, 'sales-return');
    expect(result.statusCode, result.body).toBe(201);
    const { document, note } = JSON.parse(result.body);
    expect(document).toMatchObject({ amount: '25.000000', stockValue: '11.000000' });
    expect(note).toMatchObject({ kind: 'customer_credit', returnId: document.id, applied: '0.000000', refundDue: '25.000000' });
    const ledger = await migrationPool.query(
      `SELECT a.code, (l.debit-l.credit)::text AS net FROM finance.journal_lines l
       JOIN finance.accounts a ON a.id=l.account_id WHERE l.entry_id=ANY($1::uuid[]) ORDER BY a.code`,
      [[document.journalEntryId, note.journalEntryId]],
    );
    expect(ledger.rows.map((r) => [r.code,r.net])).toEqual([
      ['1200','11.000000'],['2200','-25.000000'],['4000','25.000000'],['5000','-11.000000'],
    ]);
    expect(JSON.parse((await post(url, accountantToken, body, 'sales-return')).body).idempotentReplay).toBe(true);
    expect((await post(url, accountantToken, { ...body, quantity: '3' }, 'sales-return')).statusCode).toBe(409);
    const excess = await post(url, accountantToken, { ...body, quantity: '7' }, 'sales-extra');
    expect(JSON.parse(excess.body).code).toBe('RETURN_EXCEEDS_SOURCE');
    expect(JSON.parse((await get(url + '?side=sales', auditorToken)).body)).toHaveLength(2);
    expect(JSON.parse((await get(url + '?side=sales', otherTenantToken)).body)).toEqual([]);
  });

  it('nets unbilled sales returns and enforces standalone credits on future receipts', async () => {
    const url = '/api/v1/adjustments';
    const sources = JSON.parse((await get(url + '/sources?side=sales', auditorToken)).body);
    const s = sources.find((row: { sourceNumber: number; lineNumber: number }) => row.sourceNumber === 2 && row.lineNumber === 1);
    const body = { kind: 'sales_return', sourceLineId: s.sourceLineId, invoiceId: null, quantity: '2', amount: null,
      businessDate: '2026-12-27', reason: 'Unopened goods' };
    const result = await post(url, accountantToken, body, 'before-billing');
    expect(result.statusCode, result.body).toBe(201);
    expect(JSON.parse(result.body).note).toBeNull();
    const billed = await post('/api/v1/sales/invoices', accountantToken,
      { shipmentId: s.sourceId, businessDate: '2026-12-28', dueDate: null }, 'bill-net');
    expect(billed.statusCode, billed.body).toBe(201);
    const invoice = JSON.parse(billed.body).invoice;
    expect(invoice.totalAmount).toBe('175.000000');
    const credit = { ...body, kind: 'customer_credit', invoiceId: invoice.id,
      businessDate: '2026-12-29', quantity: null, amount: '20' };
    const posted = await post(url, accountantToken, credit, 'allowance');
    expect(posted.statusCode, posted.body).toBe(201);
    expect(JSON.parse(posted.body).document).toMatchObject({ applied: '20.000000', stockEntryId: null });
    const updated = JSON.parse((await get('/api/v1/sales/invoices/' + invoice.id, auditorToken)).body);
    expect(updated).toMatchObject({ amountOutstanding: '155.000000', amountAdjusted: '20.000000' });
    const rejected = await post('/api/v1/sales/customer-receipts', accountantToken, {
      invoiceId: invoice.id, businessDate: '2026-12-30', amount: '156', accountId: seedIds.cashA, reference: null,
    }, 'too-much');
    expect(JSON.parse(rejected.body).code).toBe('RECEIPT_OVERPAYMENT');
    const reversal = await post('/api/v1/sales/invoices/' + invoice.id + '/cancel', accountantToken,
      { businessDate: '2026-12-30', reason: 'Cannot cancel' });
    expect(JSON.parse(reversal.body).code).toBe('INVOICE_HAS_ADJUSTMENTS');
  });

  it('writes atomic audit and outbox events and publishes them through the worker role', async () => {
    const auditEvents = JSON.parse(
      (await get('/api/v1/audit-events?action=sales.&limit=100', auditorToken)).body,
    ) as AuditEvent[];
    const actions = auditEvents.map((event) => event.action);
    expect(actions).toContain('sales.sales_order.created');
    expect(actions).toContain('sales.sales_order.approved');
    expect(actions).toContain('sales.shipment.posted');
    expect(actions).toContain('sales.sales_order.cancelled');

    const orderAudit = await migrationPool.query(
      'SELECT action, entity_id FROM audit.audit_events WHERE id = $1',
      [orderAuditEventId],
    );
    expect(orderAudit.rows[0]).toMatchObject({ action: 'sales.sales_order.created', entity_id: salesOrderId });
    const shipmentAudit = await migrationPool.query(
      'SELECT action, entity_id FROM audit.audit_events WHERE id = $1',
      [shipmentAuditEventId],
    );
    expect(shipmentAudit.rows[0]).toMatchObject({ action: 'sales.shipment.posted', entity_id: shipmentId });

    const orderOutbox = await migrationPool.query(
      'SELECT event_type, payload FROM events.outbox WHERE id = $1',
      [orderOutboxEventId],
    );
    expect(orderOutbox.rows[0]?.event_type).toBe('sales.sales_order.created');
    expect(orderOutbox.rows[0]?.payload?.id).toBe(salesOrderId);
    const shipmentOutbox = await migrationPool.query(
      'SELECT event_type, payload FROM events.outbox WHERE id = $1',
      [shipmentOutboxEventId],
    );
    expect(shipmentOutbox.rows[0]?.event_type).toBe('sales.shipment.posted');
    expect(shipmentOutbox.rows[0]?.payload?.shipment?.id).toBe(shipmentId);
    expect(shipmentOutbox.rows[0]?.payload?.orderStatus).toBe('partially_shipped');

    await withTransaction(workerPool, async (client) => {
      const result = await client.query('SELECT * FROM events.claim_outbox_batch($1)', [100]);
      const claimedIds = new Set(result.rows.map((row) => row.id as string));
      expect(claimedIds.has(stockOutboxEventId)).toBe(true);
      expect(claimedIds.has(orderOutboxEventId)).toBe(true);
      expect(claimedIds.has(shipmentOutboxEventId)).toBe(true);
      for (const row of result.rows) {
        await client.query('SELECT events.mark_outbox_published($1)', [row.id]);
      }
    });

    const unpublished = await migrationPool.query(
      `SELECT count(*)::integer AS count
       FROM events.outbox
       WHERE id = ANY($1::uuid[]) AND published_at IS NULL`,
      [[stockOutboxEventId, orderOutboxEventId, shipmentOutboxEventId]],
    );
    expect(unpublished.rows[0]?.count).toBe(0);
  });
});
