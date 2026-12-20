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
