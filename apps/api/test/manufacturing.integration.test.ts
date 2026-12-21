import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';
import { startTestDatabase, type TestDatabase } from '@erp/testing';
import { createAppPool, createMigrationPool, createWorkerPool, seedIds } from '@erp/db';
import type { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';

let database: TestDatabase;
let app: NestFastifyApplication;
let server: FastifyInstance;
let appPool: Pool;
let workerPool: Pool;
let migrationPool: Pool;
let accountantToken: string;
let auditorToken: string;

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
});

afterAll(async () => {
  await app.close();
  await appPool.end();
  await workerPool.end();
  await migrationPool.end();
  await database.stop();
});

async function developmentToken(email: string): Promise<string> {
  const response = await server.inject({ method: 'POST', url: '/api/v1/auth/dev-token', payload: { email } });
  expect(response.statusCode).toBe(201);
  return JSON.parse(response.body).accessToken;
}

function post(url: string, token: string, payload?: Record<string, unknown>, key?: string) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (key !== undefined) headers['idempotency-key'] = key;
  return server.inject({ method: 'POST', url, headers, ...(payload === undefined ? {} : { payload }) });
}
function get(url: string, token: string) {
  return server.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
}
function patch(url: string, token: string, payload: Record<string, unknown>) {
  return server.inject({ method: 'PATCH', url, headers: { authorization: `Bearer ${token}` }, payload });
}
async function ok(response: ReturnType<typeof post>, status = 201) {
  const resolved = await response;
  expect(resolved.statusCode, resolved.body).toBe(status);
  return JSON.parse(resolved.body);
}

async function balance(itemId: string) {
  const balances = JSON.parse((await get('/api/v1/inventory/balances', accountantToken)).body);
  return balances.find((b: { itemId: string }) => b.itemId === itemId);
}

describe('Manufacturing', () => {
  it('issues components to WIP and receipts finished goods at consumed cost', async () => {
    // Stock 10 x itemA1 at 10.00 in the main warehouse.
    await ok(post('/api/v1/inventory/entries', accountantToken, {
      businessDate: '2026-12-10', entryType: 'receipt', description: 'Component stock', reference: null,
      lines: [{
        itemId: seedIds.itemA1, warehouseId: seedIds.warehouseMainA, toWarehouseId: null,
        quantity: '10', unitCost: '10', description: null,
      }],
    }, 'mfg-stock'));

    // BOM: 3 x itemA1 -> 2 x itemA2; version numbering starts at 1.
    const bom = await ok(post('/api/v1/manufacturing/boms', accountantToken, {
      finishedItemId: seedIds.itemA2, outputQuantity: '2',
      lines: [{ componentItemId: seedIds.itemA1, quantity: '3', warehouseId: seedIds.warehouseMainA }],
    }, 'mfg-bom'));
    expect(bom).toMatchObject({ versionNo: 1, outputQuantity: '2.000000' });
    expect(bom.lines[0]).toMatchObject({ componentSku: 'SKU-1001', lineNumber: 1 });

    const order = await ok(post('/api/v1/manufacturing/production-orders', accountantToken, {
      bomId: bom.id, quantity: '2', warehouseId: seedIds.warehouseMainA, plannedDate: '2026-12-15',
    }, 'mfg-order'));
    expect(order).toMatchObject({ status: 'planned', orderNumber: 1 });

    const started = await ok(post(`/api/v1/manufacturing/production-orders/${order.id}/start`, accountantToken, {
      businessDate: '2026-12-15',
    }, 'mfg-start'), 200);
    expect(started).toMatchObject({ status: 'in_progress', wipValue: '30.000000' });
    expect(started.journalIssueId).toBeTruthy();
    expect(await balance(seedIds.itemA1)).toMatchObject({ quantity: '7.000000', stockValue: '70.000000' });

    const issueLines = await migrationPool.query(
      `SELECT a.code, (l.debit - l.credit)::text AS net FROM finance.journal_lines l
       JOIN finance.accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY a.code`,
      [started.journalIssueId],
    );
    expect(issueLines.rows.map((r: { code: string; net: string }) => [r.code, r.net])).toEqual([
      ['1200', '-30.000000'],
      ['1210', '30.000000'],
    ]);

    const completed = await ok(post(`/api/v1/manufacturing/production-orders/${order.id}/complete`, accountantToken, {
      businessDate: '2026-12-16', goodQuantity: '2', scrapQuantity: '0',
    }, 'mfg-complete'), 200);
    expect(completed).toMatchObject({ status: 'completed', goodQuantity: '2.000000' });
    expect(await balance(seedIds.itemA2)).toMatchObject({ quantity: '2.000000', stockValue: '30.000000', averageCost: '15.000000' });
    expect(
      (await migrationPool.query("SELECT 1 FROM audit.audit_events WHERE action LIKE 'manufacturing.%'")).rowCount,
    ).toBe(4);
  });

  it('rejects insufficient components and cancels only planned orders', async () => {
    const boms = JSON.parse((await get('/api/v1/manufacturing/boms', accountantToken)).body);
    const big = await ok(post('/api/v1/manufacturing/production-orders', accountantToken, {
      bomId: boms[0].id, quantity: '100', warehouseId: seedIds.warehouseMainA, plannedDate: '2026-12-17',
    }, 'mfg-big'));
    const denied = await post(`/api/v1/manufacturing/production-orders/${big.id}/start`, accountantToken, {
      businessDate: '2026-12-17',
    }, 'mfg-big-start');
    expect(denied.statusCode).toBe(422);
    expect(JSON.parse(denied.body).code).toBe('INSUFFICIENT_COMPONENTS');

    const cancelled = await ok(post(`/api/v1/manufacturing/production-orders/${big.id}/cancel`, accountantToken, {
      reason: 'Components unavailable',
    }, 'mfg-cancel'), 200);
    expect(cancelled.status).toBe('cancelled');
    expect((await post('/api/v1/manufacturing/boms', auditorToken, {
      finishedItemId: seedIds.itemA2, outputQuantity: '1',
      lines: [{ componentItemId: seedIds.itemA1, quantity: '1', warehouseId: null }],
    }, 'mfg-denied')).statusCode).toBe(403);
  });

  it('keeps one active BOM version, rejects invalid lines and writes scrap to variance', async () => {
    const listed = JSON.parse((await get('/api/v1/manufacturing/boms', accountantToken)).body) as Array<{ id: string; versionNo: number; isActive: boolean }>;
    const v1 = listed.find((b) => b.versionNo === 1);
    expect(v1).toBeDefined();

    const v2 = await ok(post('/api/v1/manufacturing/boms', accountantToken, {
      finishedItemId: seedIds.itemA2, outputQuantity: '1',
      lines: [{ componentItemId: seedIds.itemA1, quantity: '1', warehouseId: seedIds.warehouseMainA }],
    }, 'mfg-bom-v2'));
    expect(v2).toMatchObject({ versionNo: 2, isActive: true });
    const after = JSON.parse((await get('/api/v1/manufacturing/boms', accountantToken)).body) as Array<{ id: string; isActive: boolean }>;
    expect(after.filter((b) => b.isActive)).toHaveLength(1);
    expect(after.find((b) => b.id === v1!.id)?.isActive).toBe(false);

    const stale = await post('/api/v1/manufacturing/production-orders', accountantToken, {
      bomId: v1!.id, quantity: '1', warehouseId: seedIds.warehouseMainA, plannedDate: '2026-12-18',
    }, 'mfg-stale');
    expect(stale.statusCode).toBe(404);
    expect(JSON.parse(stale.body).code).toBe('BOM_NOT_FOUND');

    const selfRef = await post('/api/v1/manufacturing/boms', accountantToken, {
      finishedItemId: seedIds.itemA1, outputQuantity: '1',
      lines: [{ componentItemId: seedIds.itemA1, quantity: '1', warehouseId: null }],
    }, 'mfg-self');
    expect(selfRef.statusCode).toBe(422);
    expect(JSON.parse(selfRef.body).code).toBe('INVALID_BOM_LINES');

    const dup = await post('/api/v1/manufacturing/boms', accountantToken, {
      finishedItemId: seedIds.itemA2, outputQuantity: '1',
      lines: [
        { componentItemId: seedIds.itemA1, quantity: '1', warehouseId: seedIds.warehouseMainA },
        { componentItemId: seedIds.itemA1, quantity: '1', warehouseId: seedIds.warehouseMainA },
      ],
    }, 'mfg-dup');
    expect(dup.statusCode).toBe(422);
    expect(JSON.parse(dup.body).code).toBe('INVALID_BOM_LINES');
    const stillActive = JSON.parse((await get('/api/v1/manufacturing/boms', accountantToken)).body) as Array<{ id: string; isActive: boolean }>;
    expect(stillActive.filter((b) => b.isActive).map((b) => b.id)).toEqual([v2.id]);

    const order = await ok(post('/api/v1/manufacturing/production-orders', accountantToken, {
      bomId: v2.id, quantity: '2', warehouseId: seedIds.warehouseMainA, plannedDate: '2026-12-18',
    }, 'mfg-scrap-order'));
    const started = await ok(post(`/api/v1/manufacturing/production-orders/${order.id}/start`, accountantToken, {
      businessDate: '2026-12-18',
    }, 'mfg-scrap-start'), 200);
    expect(started).toMatchObject({ status: 'in_progress', wipValue: '20.000000' });

    const partial = await post(`/api/v1/manufacturing/production-orders/${order.id}/complete`, accountantToken, {
      businessDate: '2026-12-19', goodQuantity: '1', scrapQuantity: '0',
    }, 'mfg-partial');
    expect(partial.statusCode).toBe(422);
    expect(JSON.parse(partial.body).code).toBe('INVALID_COMPLETION');

    const cancelled = await post(`/api/v1/manufacturing/production-orders/${order.id}/cancel`, accountantToken, {
      reason: 'Too late',
    }, 'mfg-cancel-started');
    expect(cancelled.statusCode).toBe(409);
    expect(JSON.parse(cancelled.body).code).toBe('PRODUCTION_NOT_CANCELLABLE');

    const completed = await ok(post(`/api/v1/manufacturing/production-orders/${order.id}/complete`, accountantToken, {
      businessDate: '2026-12-19', goodQuantity: '1', scrapQuantity: '1',
    }, 'mfg-scrap-complete'), 200);
    expect(completed).toMatchObject({ status: 'completed', goodQuantity: '1.000000', scrapQuantity: '1.000000' });
    expect(await balance(seedIds.itemA2)).toMatchObject({ quantity: '3.000000', stockValue: '40.000000' });
    const lines = await migrationPool.query(
      `SELECT a.code, (l.debit - l.credit)::text AS net FROM finance.journal_lines l
       JOIN finance.accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY a.code`,
      [completed.journalCompleteId],
    );
    expect(lines.rows.map((r: { code: string; net: string }) => [r.code, r.net])).toEqual([
      ['1200', '10.000000'],
      ['1210', '-20.000000'],
      ['5200', '10.000000'],
    ]);

    const replay = await ok(post(`/api/v1/manufacturing/production-orders/${order.id}/complete`, accountantToken, {
      businessDate: '2026-12-19', goodQuantity: '1', scrapQuantity: '1',
    }, 'mfg-scrap-complete'), 200);
    expect(replay.idempotentReplay).toBe(true);
    expect(await balance(seedIds.itemA2)).toMatchObject({ quantity: '3.000000', stockValue: '40.000000' });
    expect((await get('/api/v1/manufacturing/boms', auditorToken)).statusCode).toBe(200);

    const otherToken = await developmentToken('other-admin@example.test');
    expect(JSON.parse((await get('/api/v1/manufacturing/boms', otherToken)).body)).toEqual([]);
    const crossTenant = await post(`/api/v1/manufacturing/production-orders/${order.id}/cancel`, otherToken, {
      reason: 'Cross tenant attempt',
    }, 'mfg-cross');
    expect(crossTenant.statusCode).toBe(404);
    expect(JSON.parse(crossTenant.body).code).toBe('PRODUCTION_ORDER_NOT_FOUND');
  });

  it('distinguishes closed and missing periods and leaves the order planned', async () => {
    const boms = JSON.parse((await get('/api/v1/manufacturing/boms', accountantToken)).body) as Array<{ id: string; isActive: boolean }>;
    const active = boms.find((b) => b.isActive);
    expect(active).toBeDefined();
    const order = await ok(post('/api/v1/manufacturing/production-orders', accountantToken, {
      bomId: active!.id, quantity: '1', warehouseId: seedIds.warehouseMainA, plannedDate: '2026-12-20',
    }, 'mfg-period-order'));

    const closed = await post(`/api/v1/manufacturing/production-orders/${order.id}/start`, accountantToken, {
      businessDate: '2025-06-01',
    }, 'mfg-closed');
    expect(closed.statusCode).toBe(422);
    expect(JSON.parse(closed.body).code).toBe('CLOSED_PERIOD');

    const missing = await post(`/api/v1/manufacturing/production-orders/${order.id}/start`, accountantToken, {
      businessDate: '2030-01-01',
    }, 'mfg-missing');
    expect(missing.statusCode).toBe(422);
    expect(JSON.parse(missing.body).code).toBe('PERIOD_NOT_FOUND');

    const orders = JSON.parse((await get('/api/v1/manufacturing/production-orders', accountantToken)).body) as Array<{ id: string; status: string }>;
    expect(orders.find((o) => o.id === order.id)?.status).toBe('planned');

    const early = await post(`/api/v1/manufacturing/production-orders/${order.id}/complete`, accountantToken, {
      businessDate: '2026-12-20', goodQuantity: '1', scrapQuantity: '0',
    }, 'mfg-early-complete');
    expect(early.statusCode).toBe(409);
    expect(JSON.parse(early.body).code).toBe('PRODUCTION_NOT_IN_PROGRESS');

    const cancelled = await ok(post(`/api/v1/manufacturing/production-orders/${order.id}/cancel`, accountantToken, {
      reason: 'Period test cleanup',
    }, 'mfg-period-cancel'), 200);
    expect(cancelled.status).toBe('cancelled');

    // A finished item that is deactivated later cannot be planned again.
    const items = JSON.parse((await get('/api/v1/inventory/items', accountantToken)).body) as Array<{ id: string; version: number }>;
    const finished = items.find((i) => i.id === seedIds.itemA2);
    expect(finished).toBeDefined();
    await ok(patch(`/api/v1/inventory/items/${seedIds.itemA2}`, accountantToken, {
      expectedVersion: finished!.version, isActive: false,
    }), 200);
    const blocked = await post('/api/v1/manufacturing/production-orders', accountantToken, {
      bomId: active!.id, quantity: '1', warehouseId: seedIds.warehouseMainA, plannedDate: '2026-12-20',
    }, 'mfg-inactive-item');
    expect(blocked.statusCode).toBe(422);
    expect(JSON.parse(blocked.body).code).toBe('INVALID_ITEM');
  });
});
