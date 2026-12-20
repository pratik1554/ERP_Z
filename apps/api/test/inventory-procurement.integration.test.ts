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
  GoodsReceipt,
  PostGoodsReceiptResponse,
  PostPurchaseOrderResponse,
  PostStockEntryResponse,
  PurchaseOrder,
  StockBalance,
  StockEntry,
  Supplier,
  Warehouse,
  Item,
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

let stockEntryId: string;
let stockAuditEventId: string;
let stockOutboxEventId: string;
let purchaseOrderId: string;
let purchaseOrderLineIds: string[] = [];
let receiptId: string;
let receiptOutboxEventId: string;
let receiptAuditEventId: string;
let poOutboxEventId: string;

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

function stockEntryBody(overrides: Record<string, unknown> = {}) {
  return {
    businessDate: '2026-12-15',
    entryType: 'receipt',
    description: 'Opening stock',
    reference: 'GRN-OPEN',
    lines: [
      {
        itemId: seedIds.itemA1,
        warehouseId: seedIds.warehouseMainA,
        toWarehouseId: null,
        quantity: '10',
        unitCost: '5.50',
        description: 'Opening balance',
      },
    ],
    ...overrides,
  };
}

function purchaseOrderBody(overrides: Record<string, unknown> = {}) {
  return {
    supplierId: seedIds.supplierA1,
    businessDate: '2026-12-15',
    expectedDate: '2026-12-20',
    currency: 'INR',
    description: 'Raw material order',
    lines: [
      {
        itemId: seedIds.itemA1,
        description: 'Steel bearings',
        quantity: '20',
        unitPrice: '4.50',
      },
      {
        itemId: seedIds.itemA2,
        description: 'Hydraulic oil drums',
        quantity: '2',
        unitPrice: '25.00',
      },
    ],
    ...overrides,
  };
}

describe('inventory and procurement', () => {
  it('exposes seeded masters with tenant isolation and role checks', async () => {
    const warehousesResponse = await get('/api/v1/inventory/warehouses', auditorToken);
    expect(warehousesResponse.statusCode).toBe(200);
    const warehouses = JSON.parse(warehousesResponse.body) as Warehouse[];
    expect(warehouses.map((warehouse) => warehouse.code)).toEqual(['EAST', 'MAIN']);

    const itemsResponse = await get('/api/v1/inventory/items', auditorToken);
    expect(itemsResponse.statusCode).toBe(200);
    const items = JSON.parse(itemsResponse.body) as Item[];
    expect(items.map((item) => item.sku)).toEqual(['SKU-1001', 'SKU-1002']);

    const suppliersResponse = await get('/api/v1/procurement/suppliers', auditorToken);
    expect(suppliersResponse.statusCode).toBe(200);
    const suppliers = JSON.parse(suppliersResponse.body) as Supplier[];
    expect(suppliers.map((supplier) => supplier.code)).toEqual(['SUP-001', 'SUP-002']);
    expect(suppliers.every((supplier) => supplier.paymentTermsDays > 0)).toBe(true);

    const otherWarehouses = JSON.parse(
      (await get('/api/v1/inventory/warehouses', otherTenantToken)).body,
    ) as Warehouse[];
    expect(otherWarehouses.map((warehouse) => warehouse.id)).toEqual([seedIds.warehouseMainB]);

    const otherItems = JSON.parse(
      (await get('/api/v1/inventory/items', otherTenantToken)).body,
    ) as Item[];
    expect(otherItems.map((item) => item.id)).toEqual([seedIds.itemB1]);

    const otherSuppliers = JSON.parse(
      (await get('/api/v1/procurement/suppliers', otherTenantToken)).body,
    ) as Supplier[];
    expect(otherSuppliers.map((supplier) => supplier.id)).toEqual([seedIds.supplierB1]);

    const auditorWarehouse = await post('/api/v1/inventory/warehouses', auditorToken, {
      code: 'AUDIT',
      name: 'Auditor attempt',
    });
    expect(auditorWarehouse.statusCode).toBe(403);
    expect(JSON.parse(auditorWarehouse.body).code).toBe('ROLE_REQUIRED');

    const warehouse = await post('/api/v1/inventory/warehouses', accountantToken, {
      code: 'north',
      name: 'North Depot',
    });
    expect(warehouse.statusCode).toBe(201);
    const createdWarehouse = JSON.parse(warehouse.body) as Warehouse;
    expect(createdWarehouse.code).toBe('NORTH');
    expect(createdWarehouse.isActive).toBe(true);

    const duplicateWarehouse = await post('/api/v1/inventory/warehouses', accountantToken, {
      code: 'NORTH',
      name: 'Duplicate Depot',
    });
    expect(duplicateWarehouse.statusCode).toBe(409);
    expect(JSON.parse(duplicateWarehouse.body).code).toBe('WAREHOUSE_EXISTS');

    const item = await post('/api/v1/inventory/items', accountantToken, {
      sku: 'sku-3001',
      name: 'Sealing Ring Kit',
      unit: 'kit',
    });
    expect(item.statusCode).toBe(201);
    expect((JSON.parse(item.body) as Item).sku).toBe('SKU-3001');

    const duplicateItem = await post('/api/v1/inventory/items', accountantToken, {
      sku: 'SKU-3001',
      name: 'Duplicate item',
      unit: 'kit',
    });
    expect(duplicateItem.statusCode).toBe(409);
    expect(JSON.parse(duplicateItem.body).code).toBe('ITEM_EXISTS');

    const supplier = await post('/api/v1/procurement/suppliers', accountantToken, {
      code: 'sup-900',
      name: 'Summit Fasteners',
      email: null,
      paymentTermsDays: 15,
    });
    expect(supplier.statusCode).toBe(201);
    expect((JSON.parse(supplier.body) as Supplier).code).toBe('SUP-900');

    const duplicateSupplier = await post('/api/v1/procurement/suppliers', accountantToken, {
      code: 'SUP-900',
      name: 'Duplicate supplier',
      email: null,
      paymentTermsDays: 15,
    });
    expect(duplicateSupplier.statusCode).toBe(409);
    expect(JSON.parse(duplicateSupplier.body).code).toBe('SUPPLIER_EXISTS');
  });

  it('posts stock receipts, replays idempotently, and rejects conflicts', async () => {
    const missingKey = await post('/api/v1/inventory/entries', accountantToken, stockEntryBody());
    expect(missingKey.statusCode).toBe(400);
    expect(JSON.parse(missingKey.body).code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const first = await post(
      '/api/v1/inventory/entries',
      accountantToken,
      stockEntryBody(),
      'stock-receipt-1',
    );
    expect(first.statusCode).toBe(201);
    const posted = JSON.parse(first.body) as PostStockEntryResponse;
    expect(posted.idempotentReplay).toBe(false);
    expect(posted.entry.entryNumber).toBe(1);
    expect(posted.entry.fiscalYear).toBe(2026);
    expect(posted.entry.entryType).toBe('receipt');
    expect(posted.entry.lines).toHaveLength(1);
    expect(posted.entry.lines[0]?.quantity).toBe('10.000000');
    expect(posted.entry.lines[0]?.unitCost).toBe('5.500000');
    stockEntryId = posted.entry.id;
    stockAuditEventId = posted.auditEventId;
    stockOutboxEventId = posted.outboxEventId;

    const replay = await post(
      '/api/v1/inventory/entries',
      accountantToken,
      stockEntryBody(),
      'stock-receipt-1',
    );
    expect(replay.statusCode).toBe(201);
    const replayed = JSON.parse(replay.body) as PostStockEntryResponse;
    expect(replayed.entry.id).toBe(stockEntryId);
    expect(replayed.idempotentReplay).toBe(true);

    const conflict = await post(
      '/api/v1/inventory/entries',
      accountantToken,
      stockEntryBody({ description: 'Changed request' }),
      'stock-receipt-1',
    );
    expect(conflict.statusCode).toBe(409);
    expect(JSON.parse(conflict.body).code).toBe('IDEMPOTENCY_CONFLICT');

    const balances = JSON.parse(
      (await get('/api/v1/inventory/balances', auditorToken)).body,
    ) as StockBalance[];
    const mainBalance = balances.find(
      (balance) =>
        balance.itemId === seedIds.itemA1 && balance.warehouseId === seedIds.warehouseMainA,
    );
    expect(mainBalance?.quantity).toBe('10.000000');

    const entries = JSON.parse(
      (await get('/api/v1/inventory/entries', auditorToken)).body,
    ) as StockEntry[];
    expect(entries[0]?.id).toBe(stockEntryId);
  });

  it('posts issues and transfers, blocks insufficient stock, and validates lines', async () => {
    const issue = await post(
      '/api/v1/inventory/entries',
      accountantToken,
      stockEntryBody({
        entryType: 'issue',
        description: 'Production issue',
        reference: null,
        lines: [
          {
            itemId: seedIds.itemA1,
            warehouseId: seedIds.warehouseMainA,
            toWarehouseId: null,
            quantity: '3',
            unitCost: '5.50',
            description: null,
          },
        ],
      }),
      'stock-issue-1',
    );
    expect(issue.statusCode).toBe(201);
    const issued = JSON.parse(issue.body) as PostStockEntryResponse;
    expect(issued.entry.entryNumber).toBe(2);
    expect(issued.entry.lines[0]?.quantity).toBe('-3.000000');

    const insufficient = await post(
      '/api/v1/inventory/entries',
      accountantToken,
      stockEntryBody({
        entryType: 'issue',
        description: 'Too large issue',
        reference: null,
        lines: [
          {
            itemId: seedIds.itemA1,
            warehouseId: seedIds.warehouseMainA,
            toWarehouseId: null,
            quantity: '8',
            unitCost: '5.50',
            description: null,
          },
        ],
      }),
      'stock-issue-too-large',
    );
    expect(insufficient.statusCode).toBe(422);
    expect(JSON.parse(insufficient.body).code).toBe('INSUFFICIENT_STOCK');

    const transfer = await post(
      '/api/v1/inventory/entries',
      accountantToken,
      stockEntryBody({
        entryType: 'transfer',
        description: 'Rebalance stock',
        reference: null,
        lines: [
          {
            itemId: seedIds.itemA1,
            warehouseId: seedIds.warehouseMainA,
            toWarehouseId: seedIds.warehouseEastA,
            quantity: '2',
            unitCost: '5.50',
            description: 'East replenishment',
          },
        ],
      }),
      'stock-transfer-1',
    );
    expect(transfer.statusCode).toBe(201);
    const transferred = JSON.parse(transfer.body) as PostStockEntryResponse;
    expect(transferred.entry.entryNumber).toBe(3);
    expect(transferred.entry.lines).toHaveLength(2);
    expect(transferred.entry.lines.map((line) => line.quantity)).toEqual([
      '-2.000000',
      '2.000000',
    ]);

    const balances = JSON.parse(
      (await get('/api/v1/inventory/balances', auditorToken)).body,
    ) as StockBalance[];
    expect(
      balances.find(
        (balance) =>
          balance.itemId === seedIds.itemA1 && balance.warehouseId === seedIds.warehouseMainA,
      )?.quantity,
    ).toBe('5.000000');
    expect(
      balances.find(
        (balance) =>
          balance.itemId === seedIds.itemA1 && balance.warehouseId === seedIds.warehouseEastA,
      )?.quantity,
    ).toBe('2.000000');

    const sameWarehouse = await post(
      '/api/v1/inventory/entries',
      accountantToken,
      stockEntryBody({
        entryType: 'transfer',
        description: 'Invalid transfer',
        lines: [
          {
            itemId: seedIds.itemA1,
            warehouseId: seedIds.warehouseMainA,
            toWarehouseId: seedIds.warehouseMainA,
            quantity: '1',
            unitCost: '5.50',
            description: null,
          },
        ],
      }),
      'stock-transfer-invalid',
    );
    expect(sameWarehouse.statusCode).toBe(400);
    expect(JSON.parse(sameWarehouse.body).code).toBe('VALIDATION_FAILED');

    const foreignItem = await post(
      '/api/v1/inventory/entries',
      accountantToken,
      stockEntryBody({
        description: 'Foreign item attempt',
        lines: [
          {
            itemId: seedIds.itemB1,
            warehouseId: seedIds.warehouseMainA,
            toWarehouseId: null,
            quantity: '1',
            unitCost: '1',
            description: null,
          },
        ],
      }),
      'stock-foreign-item',
    );
    expect(foreignItem.statusCode).toBe(422);
    expect(JSON.parse(foreignItem.body).code).toBe('INVALID_ITEM');

    const unknownWarehouse = await post(
      '/api/v1/inventory/entries',
      accountantToken,
      stockEntryBody({
        description: 'Unknown warehouse attempt',
        lines: [
          {
            itemId: seedIds.itemA1,
            warehouseId: '01900000-0000-7000-8000-000000009999',
            toWarehouseId: null,
            quantity: '1',
            unitCost: '1',
            description: null,
          },
        ],
      }),
      'stock-unknown-warehouse',
    );
    expect(unknownWarehouse.statusCode).toBe(422);
    expect(JSON.parse(unknownWarehouse.body).code).toBe('INVALID_WAREHOUSE');

    const auditorIssue = await post(
      '/api/v1/inventory/entries',
      auditorToken,
      stockEntryBody({ entryType: 'issue' }),
      'stock-auditor',
    );
    expect(auditorIssue.statusCode).toBe(403);
    expect(JSON.parse(auditorIssue.body).code).toBe('ROLE_REQUIRED');

    const auditRow = await migrationPool.query(
      'SELECT action, entity_type, entity_id, after_state FROM audit.audit_events WHERE id = $1',
      [stockAuditEventId],
    );
    expect(auditRow.rows[0]).toMatchObject({
      action: 'inventory.stock.posted',
      entity_type: 'stock_entry',
      entity_id: stockEntryId,
    });
    expect(auditRow.rows[0]?.after_state?.id).toBe(stockEntryId);

    const outboxRow = await migrationPool.query(
      'SELECT event_type, aggregate_type, aggregate_id, payload FROM events.outbox WHERE id = $1',
      [stockOutboxEventId],
    );
    expect(outboxRow.rows[0]).toMatchObject({
      event_type: 'inventory.stock.posted',
      aggregate_type: 'stock_entry',
      aggregate_id: stockEntryId,
    });
    expect(outboxRow.rows[0]?.payload?.id).toBe(stockEntryId);
  });

  it('serializes concurrent duplicate stock entries into one ledger entry', async () => {
    const body = stockEntryBody({
      description: 'Concurrent receipt',
      reference: 'CONCURRENT',
      lines: [
        {
          itemId: seedIds.itemA2,
          warehouseId: seedIds.warehouseMainA,
          toWarehouseId: null,
          quantity: '1',
          unitCost: '25',
          description: null,
        },
      ],
    });
    const [left, right] = await Promise.all([
      post('/api/v1/inventory/entries', accountantToken, body, 'stock-concurrent'),
      post('/api/v1/inventory/entries', accountantToken, body, 'stock-concurrent'),
    ]);
    expect(left.statusCode).toBe(201);
    expect(right.statusCode).toBe(201);
    const leftBody = JSON.parse(left.body) as PostStockEntryResponse;
    const rightBody = JSON.parse(right.body) as PostStockEntryResponse;
    expect(leftBody.entry.id).toBe(rightBody.entry.id);
    expect(leftBody.idempotentReplay || rightBody.idempotentReplay).toBe(true);

    const count = await migrationPool.query(
      'SELECT count(*)::integer AS count FROM inventory.stock_entries WHERE description = $1',
      ['Concurrent receipt'],
    );
    expect(count.rows[0]?.count).toBe(1);
  });

  it('isolates inventory data by tenant and keeps the ledger read-only for the app role', async () => {
    const otherBalances = JSON.parse(
      (await get('/api/v1/inventory/balances', otherTenantToken)).body,
    ) as StockBalance[];
    expect(otherBalances).toEqual([]);

    const crossTenantEntry = await post(
      '/api/v1/inventory/entries',
      otherTenantToken,
      stockEntryBody({ description: 'Cross-tenant receipt' }),
      'stock-cross-tenant',
    );
    expect(crossTenantEntry.statusCode).toBe(422);
    expect(JSON.parse(crossTenantEntry.body).code).toBe('INVALID_ITEM');

    await withTenantTransaction(appPool, seedIds.tenantB, async (client) => {
      const entries = await client.query(
        'SELECT id FROM inventory.stock_entries WHERE id = $1',
        [stockEntryId],
      );
      expect(entries.rows).toHaveLength(0);
      const warehouses = await client.query(
        'SELECT id FROM inventory.warehouses WHERE id = $1',
        [seedIds.warehouseMainA],
      );
      expect(warehouses.rows).toHaveLength(0);
    });

    await expect(
      withTenantTransaction(appPool, seedIds.tenantA, async (client) => {
        await client.query(
          'UPDATE inventory.stock_balances SET quantity = 999 WHERE item_id = $1',
          [seedIds.itemA1],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('creates purchase orders with idempotency, approves them, and enforces lifecycle', async () => {
    const missingKey = await post(
      '/api/v1/procurement/purchase-orders',
      accountantToken,
      purchaseOrderBody(),
    );
    expect(missingKey.statusCode).toBe(400);
    expect(JSON.parse(missingKey.body).code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const first = await post(
      '/api/v1/procurement/purchase-orders',
      accountantToken,
      purchaseOrderBody(),
      'po-1',
    );
    expect(first.statusCode).toBe(201);
    const posted = JSON.parse(first.body) as PostPurchaseOrderResponse;
    expect(posted.idempotentReplay).toBe(false);
    expect(posted.order.orderNumber).toBe(1);
    expect(posted.order.fiscalYear).toBe(2026);
    expect(posted.order.status).toBe('draft');
    expect(posted.order.totalAmount).toBe('140.000000');
    expect(posted.order.lines).toHaveLength(2);
    expect(posted.order.lines[0]?.lineTotal).toBe('90.000000');
    expect(posted.order.lines[1]?.lineTotal).toBe('50.000000');
    expect(posted.order.lines[0]?.receivedQuantity).toBe('0.000000');
    purchaseOrderId = posted.order.id;
    purchaseOrderLineIds = posted.order.lines.map((line) => line.id);
    poOutboxEventId = posted.outboxEventId;

    const replay = await post(
      '/api/v1/procurement/purchase-orders',
      accountantToken,
      purchaseOrderBody(),
      'po-1',
    );
    expect(replay.statusCode).toBe(201);
    const replayed = JSON.parse(replay.body) as PostPurchaseOrderResponse;
    expect(replayed.order.id).toBe(purchaseOrderId);
    expect(replayed.idempotentReplay).toBe(true);

    const conflict = await post(
      '/api/v1/procurement/purchase-orders',
      accountantToken,
      purchaseOrderBody({ description: 'Changed order' }),
      'po-1',
    );
    expect(conflict.statusCode).toBe(409);
    expect(JSON.parse(conflict.body).code).toBe('IDEMPOTENCY_CONFLICT');

    const wrongCurrency = await post(
      '/api/v1/procurement/purchase-orders',
      accountantToken,
      purchaseOrderBody({ currency: 'USD' }),
      'po-usd',
    );
    expect(wrongCurrency.statusCode).toBe(422);
    expect(JSON.parse(wrongCurrency.body).code).toBe('INVALID_CURRENCY');

    const invalidExpectedDate = await post(
      '/api/v1/procurement/purchase-orders',
      accountantToken,
      purchaseOrderBody({ expectedDate: '2026-12-01' }),
      'po-bad-date',
    );
    expect(invalidExpectedDate.statusCode).toBe(400);
    expect(JSON.parse(invalidExpectedDate.body).code).toBe('VALIDATION_FAILED');

    const foreignSupplier = await post(
      '/api/v1/procurement/purchase-orders',
      accountantToken,
      purchaseOrderBody({ supplierId: seedIds.supplierB1 }),
      'po-foreign-supplier',
    );
    expect(foreignSupplier.statusCode).toBe(404);
    expect(JSON.parse(foreignSupplier.body).code).toBe('SUPPLIER_NOT_FOUND');

    const receiveDraft = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/receipts`,
      accountantToken,
      {
        businessDate: '2026-12-16',
        notes: 'Attempt before approval',
        lines: [
          { orderLineId: purchaseOrderLineIds[0], quantity: '1', warehouseId: seedIds.warehouseMainA },
        ],
      },
      'receipt-draft',
    );
    expect(receiveDraft.statusCode).toBe(422);
    expect(JSON.parse(receiveDraft.body).code).toBe('PURCHASE_ORDER_NOT_APPROVED');

    const auditorApprove = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/approve`,
      auditorToken,
    );
    expect(auditorApprove.statusCode).toBe(403);
    expect(JSON.parse(auditorApprove.body).code).toBe('ROLE_REQUIRED');

    const approvedResponse = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/approve`,
      accountantToken,
    );
    expect(approvedResponse.statusCode).toBe(200);
    const approved = JSON.parse(approvedResponse.body) as PurchaseOrder;
    expect(approved.status).toBe('approved');
    expect(approved.approvedBy).toBe(seedIds.accountant);
    expect(approved.approvedAt).not.toBeNull();

    const approveAgain = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/approve`,
      accountantToken,
    );
    expect(approveAgain.statusCode).toBe(409);
    expect(JSON.parse(approveAgain.body).code).toBe('PURCHASE_ORDER_NOT_DRAFT');
  });

  it('receives purchase orders partially and fully while preventing over-receipt', async () => {
    const receiptBody = {
      businessDate: '2026-12-16',
      notes: 'First delivery',
      lines: [
        { orderLineId: purchaseOrderLineIds[0], quantity: '8', warehouseId: seedIds.warehouseMainA },
        { orderLineId: purchaseOrderLineIds[1], quantity: '2', warehouseId: seedIds.warehouseMainA },
      ],
    };
    const first = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/receipts`,
      accountantToken,
      receiptBody,
      'receipt-1',
    );
    expect(first.statusCode).toBe(201);
    const posted = JSON.parse(first.body) as PostGoodsReceiptResponse;
    expect(posted.idempotentReplay).toBe(false);
    expect(posted.orderStatus).toBe('partially_received');
    expect(posted.receipt.receiptNumber).toBe(1);
    expect(posted.receipt.lines).toHaveLength(2);
    expect(posted.receipt.lines[0]?.orderLineId).toBe(purchaseOrderLineIds[0]);
    expect(posted.receipt.lines[0]?.unitCost).toBe('4.500000');
    expect(posted.receipt.lines[1]?.orderLineId).toBe(purchaseOrderLineIds[1]);
    expect(posted.receipt.lines[1]?.unitCost).toBe('25.000000');
    receiptId = posted.receipt.id;
    receiptAuditEventId = posted.auditEventId;
    receiptOutboxEventId = posted.outboxEventId;

    const replay = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/receipts`,
      accountantToken,
      receiptBody,
      'receipt-1',
    );
    expect(replay.statusCode).toBe(201);
    const replayed = JSON.parse(replay.body) as PostGoodsReceiptResponse;
    expect(replayed.receipt.id).toBe(receiptId);
    expect(replayed.idempotentReplay).toBe(true);

    const orderAfterPartial = JSON.parse(
      (await get(`/api/v1/procurement/purchase-orders/${purchaseOrderId}`, auditorToken)).body,
    ) as PurchaseOrder;
    expect(orderAfterPartial.status).toBe('partially_received');
    expect(orderAfterPartial.lines[0]?.receivedQuantity).toBe('8.000000');
    expect(orderAfterPartial.lines[0]?.remainingQuantity).toBe('12.000000');
    expect(orderAfterPartial.lines[1]?.receivedQuantity).toBe('2.000000');
    expect(orderAfterPartial.lines[1]?.remainingQuantity).toBe('0.000000');

    const overReceipt = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/receipts`,
      accountantToken,
      {
        businessDate: '2026-12-16',
        notes: 'Too many',
        lines: [
          { orderLineId: purchaseOrderLineIds[0], quantity: '13', warehouseId: seedIds.warehouseMainA },
        ],
      },
      'receipt-over',
    );
    expect(overReceipt.statusCode).toBe(422);
    expect(JSON.parse(overReceipt.body).code).toBe('OVER_RECEIPT');

    const duplicateLine = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/receipts`,
      accountantToken,
      {
        businessDate: '2026-12-16',
        notes: 'Duplicate lines',
        lines: [
          { orderLineId: purchaseOrderLineIds[0], quantity: '1', warehouseId: seedIds.warehouseMainA },
          { orderLineId: purchaseOrderLineIds[0], quantity: '1', warehouseId: seedIds.warehouseMainA },
        ],
      },
      'receipt-duplicate-line',
    );
    expect(duplicateLine.statusCode).toBe(400);
    expect(JSON.parse(duplicateLine.body).code).toBe('VALIDATION_FAILED');

    const badWarehouse = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/receipts`,
      accountantToken,
      {
        businessDate: '2026-12-16',
        notes: 'Unknown warehouse',
        lines: [
          {
            orderLineId: purchaseOrderLineIds[0],
            quantity: '1',
            warehouseId: '01900000-0000-7000-8000-000000009999',
          },
        ],
      },
      'receipt-bad-warehouse',
    );
    expect(badWarehouse.statusCode).toBe(422);
    expect(JSON.parse(badWarehouse.body).code).toBe('INVALID_WAREHOUSE');

    const orderAfterFailedReceipt = JSON.parse(
      (await get(`/api/v1/procurement/purchase-orders/${purchaseOrderId}`, auditorToken)).body,
    ) as PurchaseOrder;
    expect(orderAfterFailedReceipt.lines[0]?.receivedQuantity).toBe('8.000000');

    const finalReceipt = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/receipts`,
      accountantToken,
      {
        businessDate: '2026-12-17',
        notes: 'Balance delivery',
        lines: [
          { orderLineId: purchaseOrderLineIds[0], quantity: '12', warehouseId: seedIds.warehouseMainA },
        ],
      },
      'receipt-2',
    );
    expect(finalReceipt.statusCode).toBe(201);
    const completed = JSON.parse(finalReceipt.body) as PostGoodsReceiptResponse;
    expect(completed.orderStatus).toBe('received');
    expect(completed.receipt.receiptNumber).toBe(2);

    const completedOrder = JSON.parse(
      (await get(`/api/v1/procurement/purchase-orders/${purchaseOrderId}`, auditorToken)).body,
    ) as PurchaseOrder;
    expect(completedOrder.status).toBe('received');
    expect(completedOrder.lines[0]?.remainingQuantity).toBe('0.000000');

    const receiveAgain = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/receipts`,
      accountantToken,
      {
        businessDate: '2026-12-17',
        notes: 'Extra delivery',
        lines: [
          { orderLineId: purchaseOrderLineIds[0], quantity: '1', warehouseId: seedIds.warehouseMainA },
        ],
      },
      'receipt-3',
    );
    expect(receiveAgain.statusCode).toBe(409);
    expect(JSON.parse(receiveAgain.body).code).toBe('PURCHASE_ORDER_NOT_RECEIVABLE');

    const cancelReceived = await post(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}/cancel`,
      accountantToken,
      { reason: 'No longer required' },
    );
    expect(cancelReceived.statusCode).toBe(409);
    expect(JSON.parse(cancelReceived.body).code).toBe('PURCHASE_ORDER_NOT_CANCELLABLE');

    const receipts = JSON.parse(
      (await get('/api/v1/procurement/goods-receipts', auditorToken)).body,
    ) as GoodsReceipt[];
    expect(receipts.map((receipt) => receipt.receiptNumber)).toEqual([2, 1]);
    expect(receipts[0]?.orderId).toBe(purchaseOrderId);

    const balancesAfterReceipt = JSON.parse(
      (await get('/api/v1/inventory/balances', auditorToken)).body,
    ) as StockBalance[];
    expect(
      balancesAfterReceipt.find(
        (balance) =>
          balance.itemId === seedIds.itemA1 && balance.warehouseId === seedIds.warehouseMainA,
      )?.quantity,
    ).toBe('25.000000');
    expect(
      balancesAfterReceipt.find(
        (balance) =>
          balance.itemId === seedIds.itemA2 && balance.warehouseId === seedIds.warehouseMainA,
      )?.quantity,
    ).toBe('3.000000');

    const entriesAfterReceipt = JSON.parse(
      (await get('/api/v1/inventory/entries', auditorToken)).body,
    ) as StockEntry[];
    expect(entriesAfterReceipt.filter((entry) => entry.entryType === 'receipt')).toHaveLength(4);
    expect(entriesAfterReceipt.filter((entry) => entry.reference?.startsWith('PO-2026-'))).toHaveLength(2);
    expect(balancesAfterReceipt.find((b) => b.itemId === seedIds.itemA1 && b.warehouseId === seedIds.warehouseMainA))
      .toMatchObject({ averageCost: '4.700000', stockValue: '117.500000' });
    const purchaseJournals = await migrationPool.query(
      `SELECT a.code, sum(l.debit - l.credit)::text AS net
       FROM inventory.stock_entries e JOIN finance.journal_lines l ON l.entry_id = e.journal_entry_id
       JOIN finance.accounts a ON a.id = l.account_id
       WHERE e.reference LIKE 'PO-2026-%' GROUP BY a.code ORDER BY a.code`,
    );
    expect(purchaseJournals.rows).toEqual([{ code: '1200', net: '140.000000' }, { code: '2100', net: '-140.000000' }]);

    const auditEvents = JSON.parse(
      (await get('/api/v1/audit-events?action=procurement.&limit=100', auditorToken)).body,
    ) as AuditEvent[];
    const actions = auditEvents.map((event) => event.action);
    expect(actions).toContain('procurement.purchase_order.created');
    expect(actions).toContain('procurement.purchase_order.approved');
    expect(actions).toContain('procurement.goods_receipt.posted');

    const receiptAudit = await migrationPool.query(
      'SELECT action, entity_id FROM audit.audit_events WHERE id = $1',
      [receiptAuditEventId],
    );
    expect(receiptAudit.rows[0]).toMatchObject({
      action: 'procurement.goods_receipt.posted',
      entity_id: receiptId,
    });
    const receiptOutbox = await migrationPool.query(
      'SELECT event_type, payload FROM events.outbox WHERE id = $1',
      [receiptOutboxEventId],
    );
    expect(receiptOutbox.rows[0]?.event_type).toBe('procurement.goods_receipt.posted');
    expect(receiptOutbox.rows[0]?.payload?.receipt?.id).toBe(receiptId);
  });

  it('cancels open purchase orders and enforces tenant isolation', async () => {
    const created = await post(
      '/api/v1/procurement/purchase-orders',
      accountantToken,
      purchaseOrderBody({
        description: 'Order to cancel',
        lines: [
          {
            itemId: seedIds.itemA1,
            description: 'Cancel line',
            quantity: '1',
            unitPrice: '10',
          },
        ],
      }),
      'po-cancel',
    );
    expect(created.statusCode).toBe(201);
    const orderId = (JSON.parse(created.body) as PostPurchaseOrderResponse).order.id;

    const shortReason = await post(
      `/api/v1/procurement/purchase-orders/${orderId}/cancel`,
      accountantToken,
      { reason: 'x' },
    );
    expect(shortReason.statusCode).toBe(400);
    expect(JSON.parse(shortReason.body).code).toBe('VALIDATION_FAILED');

    const cancelledResponse = await post(
      `/api/v1/procurement/purchase-orders/${orderId}/cancel`,
      accountantToken,
      { reason: 'No longer required' },
    );
    expect(cancelledResponse.statusCode).toBe(200);
    const cancelled = JSON.parse(cancelledResponse.body) as PurchaseOrder;
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelReason).toBe('No longer required');
    expect(cancelled.cancelledBy).toBe(seedIds.accountant);
    expect(cancelled.cancelledAt).not.toBeNull();

    const approveCancelled = await post(
      `/api/v1/procurement/purchase-orders/${orderId}/approve`,
      accountantToken,
    );
    expect(approveCancelled.statusCode).toBe(409);
    expect(JSON.parse(approveCancelled.body).code).toBe('PURCHASE_ORDER_NOT_DRAFT');

    const cancelAgain = await post(
      `/api/v1/procurement/purchase-orders/${orderId}/cancel`,
      accountantToken,
      { reason: 'Repeated cancellation' },
    );
    expect(cancelAgain.statusCode).toBe(409);
    expect(JSON.parse(cancelAgain.body).code).toBe('PURCHASE_ORDER_NOT_CANCELLABLE');

    const otherTenantOrder = await get(
      `/api/v1/procurement/purchase-orders/${purchaseOrderId}`,
      otherTenantToken,
    );
    expect(otherTenantOrder.statusCode).toBe(404);

    const otherTenantOrders = JSON.parse(
      (await get('/api/v1/procurement/purchase-orders', otherTenantToken)).body,
    ) as PurchaseOrder[];
    expect(otherTenantOrders).toEqual([]);

    const otherTenantReceipts = JSON.parse(
      (await get('/api/v1/procurement/goods-receipts', otherTenantToken)).body,
    ) as GoodsReceipt[];
    expect(otherTenantReceipts).toEqual([]);

    const crossTenantCreate = await post(
      '/api/v1/procurement/purchase-orders',
      otherTenantToken,
      purchaseOrderBody({ supplierId: seedIds.supplierA1 }),
      'po-other-tenant',
    );
    expect(crossTenantCreate.statusCode).toBe(404);
    expect(JSON.parse(crossTenantCreate.body).code).toBe('SUPPLIER_NOT_FOUND');

    const crossTenantApprove = await post(
      `/api/v1/procurement/purchase-orders/${orderId}/approve`,
      otherTenantToken,
    );
    expect(crossTenantApprove.statusCode).toBe(404);
    expect(JSON.parse(crossTenantApprove.body).code).toBe('PURCHASE_ORDER_NOT_FOUND');

    await withTenantTransaction(appPool, seedIds.tenantB, async (client) => {
      const orders = await client.query(
        'SELECT id FROM procurement.purchase_orders WHERE id = $1',
        [purchaseOrderId],
      );
      expect(orders.rows).toHaveLength(0);
      const suppliers = await client.query(
        'SELECT id FROM procurement.suppliers WHERE id = $1',
        [seedIds.supplierA1],
      );
      expect(suppliers.rows).toHaveLength(0);
    });
  });

  it('costs transfers and final depletion from carrying value and replays one journal', async () => {
    const item = await post('/api/v1/inventory/items', accountantToken, {
      sku: 'COST-TEST', name: 'Valuation sample', unit: 'each',
    });
    const itemId = JSON.parse(item.body).id;
    const move = (entryType: string, quantity: string, unitCost: string, key: string, east = false) =>
      post('/api/v1/inventory/entries', accountantToken, stockEntryBody({
        businessDate: '2026-12-19', entryType, description: key,
        lines: [{
          itemId, warehouseId: east ? seedIds.warehouseEastA : seedIds.warehouseMainA,
          toWarehouseId: entryType === 'transfer' ? seedIds.warehouseEastA : null,
          quantity, unitCost, description: null,
        }],
      }), key);
    const balances = async () => (JSON.parse((await get('/api/v1/inventory/balances', auditorToken)).body) as StockBalance[])
      .filter((b) => b.itemId === itemId);
    expect((await move('receipt', '2', '1', 'cost-a')).statusCode).toBe(201);
    expect((await move('receipt', '1', '2', 'cost-b')).statusCode).toBe(201);
    expect((await balances())[0]).toMatchObject({ stockValue: '4.000000', averageCost: '1.333333' });
    const transfer = JSON.parse((await move('transfer', '1', '999', 'cost-transfer')).body).entry;
    expect(transfer.journalEntryId).toBeNull();
    expect(transfer.lines.map((l: { lineValue: string }) => l.lineValue)).toEqual(['-1.333333', '1.333333']);
    expect((await balances()).find((b) => b.warehouseId === seedIds.warehouseEastA))
      .toMatchObject({ stockValue: '1.333333', averageCost: '1.333333' });
    const issue = JSON.parse((await move('issue', '2', '999', 'cost-issue')).body).entry;
    expect(issue.lines[0]).toMatchObject({ lineValue: '-2.666667', unitCost: '1.333334' });
    const replay = JSON.parse((await move('issue', '2', '999', 'cost-issue')).body);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.entry.journalEntryId).toBe(issue.journalEntryId);
    expect((await move('issue', '1', '0', 'cost-east', true)).statusCode).toBe(201);
    for (const balance of await balances()) {
      expect(balance).toMatchObject({ quantity: '0.000000', stockValue: '0.000000', averageCost: '0.000000' });
    }
    const totals = await migrationPool.query(
      `SELECT count(*)::int AS journals, sum(l.debit - l.credit)::text AS net
       FROM inventory.stock_entries e JOIN finance.journal_lines l ON e.journal_entry_id = l.entry_id
       WHERE e.description LIKE 'cost-%' AND l.account_id = $1`, [seedIds.inventoryA],
    );
    expect(totals.rows[0]).toEqual({ journals: 4, net: '0.000000' });
  });

  it('rolls back stock and the idempotency key if the clearing account is inactive', async () => {
    const body = stockEntryBody({ businessDate: '2026-12-20', description: 'Missing mapping' });
    const before = (await get('/api/v1/inventory/balances', auditorToken)).body;
    await migrationPool.query('UPDATE finance.accounts SET is_active = false WHERE id = $1', [seedIds.grniA]);
    try {
      const failed = await post('/api/v1/inventory/entries', accountantToken, body, 'no-grni');
      expect(JSON.parse(failed.body).code).toBe('ACCOUNT_MAPPING_MISSING');
      expect((await get('/api/v1/inventory/balances', auditorToken)).body).toBe(before);
      expect((await migrationPool.query("SELECT 1 FROM platform.idempotency_records WHERE idempotency_key = 'no-grni'")).rowCount).toBe(0);
    } finally {
      await migrationPool.query('UPDATE finance.accounts SET is_active = true WHERE id = $1', [seedIds.grniA]);
    }
  });

  it('allows zero-cost receipts, calculates issues without a supplied cost and rejects older dates', async () => {
    const line = { itemId: seedIds.itemA2, warehouseId: seedIds.warehouseEastA,
      toWarehouseId: null, quantity: '1', description: null };
    const url = '/api/v1/inventory/entries';
    const receipt = stockEntryBody({ businessDate: '2026-12-20', lines: [{ ...line, unitCost: '0' }] });
    const received = await post(url, accountantToken, receipt, 'zero-receipt');
    expect(JSON.parse(received.body).entry.journalEntryId).toBeNull();
    const issue = stockEntryBody({ entryType: 'issue', lines: [line] });
    const older = await post(url, accountantToken, issue, 'older-issue');
    expect(JSON.parse(older.body).code).toBe('STOCK_DATE_ORDER');
    const issued = await post(url, accountantToken, { ...issue, businessDate: '2026-12-20' }, 'zero-issue');
    expect(JSON.parse(issued.body).entry).toMatchObject({
      journalEntryId: null, lines: [{ unitCost: '0.000000', lineValue: '0.000000' }],
    });
  });

  const invoicesUrl = '/api/v1/procurement/invoices';
  const paymentsUrl = '/api/v1/procurement/supplier-payments';
  const aging = async (date: string, token = auditorToken) =>
    JSON.parse((await get('/api/v1/procurement/ap-aging?asOf=' + date, token)).body);
  const net = async (ids: string[]) => (await migrationPool.query(
    `SELECT a.code, sum(l.debit - l.credit)::text AS net
     FROM finance.journal_lines l JOIN finance.accounts a ON a.id = l.account_id
     WHERE l.entry_id = ANY($1::uuid[]) GROUP BY a.code ORDER BY a.code`, [ids],
  )).rows;

  it('clears only the received amount, settles AP once and ages by effective date', async () => {
    const body = { receiptId, supplierReference: 'ACME-01', businessDate: '2026-12-18', dueDate: '2026-12-20' };
    expect((await post(invoicesUrl, auditorToken, body, 'ap-denied')).statusCode).toBe(403);
    expect((await post(invoicesUrl, otherTenantToken, body, 'ap-foreign')).statusCode).toBe(404);
    expect((await post(invoicesUrl, accountantToken, body)).statusCode).toBe(400);
    const result = await post(invoicesUrl, accountantToken, body, 'ap-01');
    expect(result.statusCode, result.body).toBe(201);
    const { invoice, auditEventId, outboxEventId } = JSON.parse(result.body);
    expect(invoice).toMatchObject({ totalAmount: '86.000000', amountPaid: '0.000000', supplierReference: 'ACME-01' });
    expect(await net([invoice.journalEntryId])).toEqual([
      { code: '2000', net: '-86.000000' }, { code: '2100', net: '86.000000' },
    ]);
    expect((await migrationPool.query('SELECT 1 FROM audit.audit_events WHERE id = $1', [auditEventId])).rowCount).toBe(1);
    expect((await migrationPool.query('SELECT 1 FROM events.outbox WHERE id = $1', [outboxEventId])).rowCount).toBe(1);
    expect(JSON.parse((await post(invoicesUrl, accountantToken, body, 'ap-01')).body).idempotentReplay).toBe(true);
    expect((await post(invoicesUrl, accountantToken, body, 'ap-duplicate')).statusCode).toBe(409);
    expect((await get(invoicesUrl + '/' + invoice.id, otherTenantToken)).statusCode).toBe(404);
    const payment = { invoiceId: invoice.id, amount: '36', businessDate: '2026-12-21', accountId: seedIds.cashA, reference: 'BANK-01' };
    const invalid = await post(paymentsUrl, accountantToken, { ...payment, accountId: seedIds.inventoryA }, 'bad-bank');
    expect(JSON.parse(invalid.body).code).toBe('INVALID_ACCOUNT');
    const pay = () => post(paymentsUrl, accountantToken, payment, 'pay-01');
    const results = await Promise.all([pay(), pay()]);
    const posted = results.map((r) => JSON.parse(r.body));
    expect(posted.map((p) => p.idempotentReplay).sort()).toEqual([false, true]);
    expect(posted[0].invoiceOutstandingAmount).toBe('50.000000');
    expect((await post(paymentsUrl, accountantToken, { ...payment, amount: '50.01' }, 'pay-extra')).statusCode).toBe(422);
    expect((await post(invoicesUrl + '/' + invoice.id + '/cancel', accountantToken,
      { businessDate: '2026-12-22', reason: 'Already paid' })).statusCode).toBe(409);
    expect(await aging('2026-12-17')).toEqual([]);
    expect((await aging('2026-12-20'))[0].currentAmount).toBe('86.000000');
    for (const [date, field] of [['2026-12-21','days1to30Amount'],['2027-01-20','days31to60Amount'],
      ['2027-02-20','days61to90Amount'],['2027-03-21','over90Amount']] as const) {
      expect((await aging(date))[0][field]).toBe('50.000000');
    }
    expect(await aging('2026-12-21', otherTenantToken)).toEqual([]);
    const final = await post(paymentsUrl, accountantToken, { ...payment, amount: '50', businessDate: '2026-12-22' }, 'pay-final');
    expect(final.statusCode, final.body).toBe(201);
    expect(await aging('2026-12-22')).toEqual([]);
    expect((await aging('2026-12-21'))[0].totalOutstanding).toBe('50.000000');
    expect(await net([posted[0].payment.journalEntryId, JSON.parse(final.body).payment.journalEntryId])).toEqual([
      { code: '1000', net: '-86.000000' }, { code: '2000', net: '86.000000' },
    ]);
    expect(JSON.parse((await get(paymentsUrl, auditorToken)).body)).toHaveLength(2);
  });

  it('restores the GRNI credit on reversal and preserves historical AP aging', async () => {
    const receipts = JSON.parse((await get('/api/v1/procurement/goods-receipts', auditorToken)).body);
    const body = { receiptId: receipts[0].id, supplierReference: 'acme-01', businessDate: '2026-12-23', dueDate: null };
    const duplicate = await post(invoicesUrl, accountantToken, body, 'ap-ref');
    expect(JSON.parse(duplicate.body).code).toBe('SUPPLIER_REFERENCE_EXISTS');
    const result = await post(invoicesUrl, accountantToken, { ...body, supplierReference: 'ACME-02' }, 'ap-02');
    expect(result.statusCode, result.body).toBe(201);
    const { invoice } = JSON.parse(result.body);
    expect(invoice.dueDate).toBe('2027-01-22');
    const cancelled = await post(invoicesUrl + '/' + invoice.id + '/cancel', accountantToken,
      { businessDate: '2026-12-24', reason: 'Supplier correction' });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(await net([invoice.journalEntryId, JSON.parse(cancelled.body).reversalJournalEntryId])).toEqual([
      { code: '2000', net: '0.000000' }, { code: '2100', net: '0.000000' },
    ]);
    expect((await aging('2026-12-23'))[0].totalOutstanding).toBe('54.000000');
    expect(await aging('2026-12-24')).toEqual([]);
  });

  it('clears only the warehouse part of a mixed bill and prevents concurrent overpayment', async () => {
    const orders = '/api/v1/procurement/purchase-orders';
    const created = await post(orders, accountantToken, purchaseOrderBody({
      lines: [
        { itemId: seedIds.itemA1, description: 'Parts', quantity: '2', unitPrice: '4.25' },
        { itemId: null, description: 'Delivery', quantity: '1', unitPrice: '3' },
        { itemId: seedIds.itemA2, description: 'Direct use', quantity: '1', unitPrice: '2' },
      ],
    }), 'mixed-po');
    expect(created.statusCode, created.body).toBe(201);
    const { order } = JSON.parse(created.body) as PostPurchaseOrderResponse;
    const path = orders + '/' + order.id;
    expect((await post(path + '/approve', accountantToken)).statusCode).toBe(200);
    const received = await post(path + '/receipts', accountantToken, {
      businessDate: '2026-12-25', notes: null,
      lines: order.lines.map((l, i) => ({
        orderLineId: l.id, quantity: l.quantity, warehouseId: i === 0 ? seedIds.warehouseMainA : null,
      })),
    }, 'mixed-gr');
    expect(received.statusCode, received.body).toBe(201);
    const receipt = JSON.parse(received.body).receipt;
    const unbilled = async () => JSON.parse((await get(
      '/api/v1/procurement/goods-receipts?unbilled=yes&limit=1&offset=0', auditorToken,
    )).body);
    expect((await unbilled())[0]).toMatchObject({ id: receipt.id, receiptTotal: '13.500000', supplierId: seedIds.supplierA1 });
    const body = { receiptId: receipt.id, supplierReference: 'ACME-03', businessDate: '2026-12-25', dueDate: null };
    const tooEarly = await post(invoicesUrl, accountantToken, { ...body, businessDate: '2026-12-24' }, 'early-bill');
    expect(JSON.parse(tooEarly.body).code).toBe('AP_DATE_ORDER');
    const billed = await post(invoicesUrl, accountantToken, body, 'mixed-bill');
    expect(billed.statusCode, billed.body).toBe(201);
    const { invoice } = JSON.parse(billed.body);
    expect((await unbilled())[0].id).not.toBe(receipt.id);
    expect(await net([invoice.journalEntryId])).toEqual([
      { code: '2000', net: '-13.500000' }, { code: '2100', net: '8.500000' }, { code: '5100', net: '5.000000' },
    ]);
    const pay = (key: string) => post(paymentsUrl, accountantToken,
      { invoiceId: invoice.id, businessDate: '2026-12-26', accountId: seedIds.cashA, amount: '10', reference: null }, key);
    const attempts = await Promise.all([pay('race-a'), pay('race-b')]);
    expect(attempts.map((r) => r.statusCode).sort()).toEqual([201, 422]);
    expect((await aging('2026-12-26'))[0].totalOutstanding).toBe('3.500000');
    expect(JSON.parse((await get(paymentsUrl, otherTenantToken)).body)).toEqual([]);
  });

  it('nets purchase returns against GRNI and issues debit notes only for billed quantities', async () => {
    const url = '/api/v1/adjustments';
    const source = JSON.parse((await get(url + '/sources?side=purchase', auditorToken)).body)
      .find((s: { sourceNumber: number }) => s.sourceNumber === 2);
    const body = { kind: 'purchase_return', sourceLineId: source.sourceLineId, invoiceId: null,
      quantity: '2', amount: null, reason: 'Wrong parts', businessDate: '2026-12-27' };
    const first = await post(url, accountantToken, body, 'pre-ap');
    expect(first.statusCode, first.body).toBe(201);
    const { document, note } = JSON.parse(first.body);
    expect(note).toBeNull();
    expect(await net([document.journalEntryId])).toContainEqual({ code: '2100', net: '9.000000' });
    const bill = await post(invoicesUrl, accountantToken, { receiptId: source.sourceId, businessDate: '2026-12-28',
      supplierReference: 'AP-NET', dueDate: null }, 'bill-net');
    expect(bill.statusCode, bill.body).toBe(201);
    const { invoice } = JSON.parse(bill.body);
    expect(invoice.totalAmount).toBe('45.000000');
    const billed = { ...body, invoiceId: invoice.id, businessDate: '2026-12-29' };
    const second = await post(url, accountantToken, billed, 'post-ap');
    expect(second.statusCode, second.body).toBe(201);
    const linked = JSON.parse(second.body);
    expect(linked.note).toMatchObject({ kind: 'supplier_debit', applied: '9.000000', refundDue: '0.000000' });
    expect(await net([linked.document.journalEntryId, linked.note.journalEntryId])).toContainEqual({ code: '2100', net: '0.000000' });
    const debit = { ...billed, kind: 'supplier_debit', quantity: null, amount: '5', reason: 'Price allowance' };
    const standalone = await post(url, accountantToken, debit, 'price-note');
    expect(standalone.statusCode, standalone.body).toBe(201);
    expect(await net([JSON.parse(standalone.body).document.journalEntryId])).toEqual([
      { code: '2000', net: '5.000000' }, { code: '5200', net: '-5.000000' },
    ]);
    expect((await aging('2026-12-28'))[0].totalOutstanding).toBe('48.500000');
    expect((await aging('2026-12-29'))[0].totalOutstanding).toBe('34.500000');
    const over = await post(url, accountantToken, { ...debit, amount: '32' }, 'over-note');
    expect(JSON.parse(over.body).code).toBe('NOTE_EXCEEDS_SOURCE');
    const paid = await post(paymentsUrl, accountantToken, { invoiceId: invoice.id, businessDate: '2026-12-30',
      amount: '31', accountId: seedIds.cashA, reference: null }, 'pay-net');
    expect(JSON.parse(paid.body).invoiceOutstandingAmount).toBe('0.000000');
  });

  it('rolls back both sides on missing refund mapping and serializes competing purchase returns', async () => {
    const url = '/api/v1/adjustments';
    const source = JSON.parse((await get(url + '/sources?side=purchase', auditorToken)).body)
      .find((s: { sourceId: string; lineNumber: number }) => s.sourceId === receiptId && s.lineNumber === 2);
    const body = { kind: 'purchase_return', sourceLineId: source.sourceLineId, invoiceId: source.invoiceId,
      quantity: '1.5', amount: null, reason: 'Defective lot', businessDate: '2026-12-30' };
    const send = (key: string) => post(url, accountantToken, body, key);
    const balances = async () => (await get('/api/v1/inventory/balances', auditorToken)).body;
    const before = await balances();
    const mapping = (active: boolean) => migrationPool.query(
      "UPDATE finance.accounts SET is_active=$1 WHERE tenant_id=$2 AND code='1150'", [active,seedIds.tenantA],
    );
    await mapping(false);
    try {
      expect(JSON.parse((await send('purchase-race-a')).body).code).toBe('ACCOUNT_MAPPING_MISSING');
      expect(await balances()).toBe(before);
      expect((await migrationPool.query("SELECT 1 FROM adjustments.documents WHERE reason='Defective lot'")).rowCount).toBe(0);
    } finally {
      await mapping(true);
    }
    const attempts = await Promise.all([send('purchase-race-a'), send('purchase-race-b')]);
    expect(attempts.map((r) => r.statusCode).sort()).toEqual([201,422]);
    const { document, note } = JSON.parse(attempts.find((r) => r.statusCode === 201)!.body);
    expect(note).toMatchObject({ refundDue: '37.500000', applied: '0.000000', returnId: document.id });
    expect(await net([note.journalEntryId])).toEqual([
      { code: '1150', net: '37.500000' }, { code: '2100', net: '-37.500000' },
    ]);
    for (const id of [document.id, note.id]) {
      expect((await migrationPool.query('SELECT 1 FROM audit.audit_events WHERE entity_id=$1',[id])).rowCount).toBe(1);
      expect((await migrationPool.query('SELECT 1 FROM events.outbox WHERE aggregate_id=$1',[id])).rowCount).toBe(1);
    }
    await withTenantTransaction(appPool,seedIds.tenantA,async (client) => {
      await expect(client.query('DELETE FROM adjustments.documents WHERE id=$1',[document.id])).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('publishes inventory and procurement outbox events through the worker role', async () => {
    await withTransaction(workerPool, async (client) => {
      const result = await client.query('SELECT * FROM events.claim_outbox_batch($1)', [100]);
      const claimedIds = new Set(result.rows.map((row) => row.id as string));
      expect(claimedIds.has(stockOutboxEventId)).toBe(true);
      expect(claimedIds.has(poOutboxEventId)).toBe(true);
      expect(claimedIds.has(receiptOutboxEventId)).toBe(true);
      for (const row of result.rows) {
        await client.query('SELECT events.mark_outbox_published($1)', [row.id]);
      }
    });

    const unpublished = await migrationPool.query(
      `SELECT count(*)::integer AS count
       FROM events.outbox
       WHERE id = ANY($1::uuid[]) AND published_at IS NULL`,
      [[stockOutboxEventId, poOutboxEventId, receiptOutboxEventId]],
    );
    expect(unpublished.rows[0]?.count).toBe(0);
  });
});
