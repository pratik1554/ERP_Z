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
let otherTenantToken: string;

let adminToken: string;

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

  adminToken = await developmentToken('dev-admin@example.test');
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

function post(url: string, token: string, payload?: Record<string, unknown>, idempotencyKey?: string) {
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

const url = '/api/v1/year-end';
async function preview(token = auditorToken, year = 2025) {
  const r = await get(url + '?year=' + year, token);
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
}
function command(version: string, action = 'close') {
  return { year: 2025, reason: 'Annual review complete', version, action };
}
async function ok(path: string, body: Record<string, unknown>, key: string) {
  const r = await post(path, adminToken, body, key);
  expect(r.statusCode, r.body).toBe(path.includes('/periods/') ? 200 : 201);
  return r.json();
}
const sale = {
  businessDate: '2025-12-30',
  description: 'Cash sale with costs',
  currency: 'INR',
  lines: [
    { description: null, accountId: seedIds.cashA, debit: '80.000001', credit: '0' },
    { description: null, accountId: seedIds.expenseA, debit: '20', credit: '0' },
    { description: null, accountId: seedIds.revenueA, credit: '100.000001', debit: '0' },
  ],
};
const pl = '/api/v1/reports/profit-and-loss?from=2025-01-01&to=2025-12-31';
const sheet = '/api/v1/reports/balance-sheet?asOf=2026-01-01';

let periodId: string;
describe('Fiscal year end', () => {
  it('enforces readiness and administrator approval', async () => {
    const draft = await preview();
    periodId = (await get('/api/v1/periods', adminToken))
      .json()
      .find((p: { fiscalYear: number }) => p.fiscalYear === 2025).id;
    expect(draft.issues.join(' ')).toContain('Reopen');
    expect((await post(url, accountantToken, command(draft.version), 'no-role')).statusCode).toBe(403);
    expect((await post(url, adminToken, command(draft.version), 'blocked')).statusCode).toBe(422);
    expect((await preview(adminToken, 2027)).issues.length).toBeGreaterThan(0);
    await ok('/api/v1/periods/' + periodId + '/reopen', { reason: 'Prepare annual close' }, 'open');
  });
  it('blocks draft statements and supports closing and reopening an empty year', async () => {
    const treasury = '/api/v1/treasury';
    const accountId = seedIds.cashA;
    const bank = await ok(
      treasury,
      {
        command: {
          kind: 'import',
          accountId,
          opening: '0',
          closing: '5',
          from: '2025-12-01',
          to: '2025-12-31',
          rows: [{ date: '2025-12-15', amount: '5', reference: 'review' }],
        },
      },
      'statement',
    );
    const blocked = await preview();
    expect(blocked.issues.join(' ')).toContain('draft bank statements');
    expect((await post(url, adminToken, command(blocked.version), 'blocked-bank')).statusCode).toBe(422);
    await ok(treasury, { command: { kind: 'discard', accountId, statementId: bank.statementId } }, 'discard');
    const empty = await preview();
    const result = await ok(url, command(empty.version), 'empty');
    expect(result.journalId).toBeNull();
    expect((await preview()).opening).toEqual([]);
    const reopened = await ok(url, command((await preview()).version, 'reopen'), 'empty-reopen');
    expect(reopened.journalId).toBeNull();
    expect((await post(url, adminToken, command(empty.version), 'old-empty')).statusCode).toBe(409);
  });
  it('rejects stale previews, posts only once, and carries forward without duplication', async () => {
    const empty = await preview();
    expect(empty.issues).toEqual([]);
    await ok('/api/v1/journals', sale, 'sale');
    expect((await post(url, adminToken, command(empty.version), 'stale')).statusCode).toBe(409);
    const ready = await preview();
    expect(ready.net).toBe('80.000001');
    expect(ready.opening).toMatchObject([
      { code: '1000', debit: '80.000001' },
      { code: '3100', credit: '80.000001' },
    ]);
    expect(ready.lines).toHaveLength(3);
    const body = command(ready.version);
    const results = await Promise.all(['one', 'two'].map((k) => post(url, adminToken, body, k)));
    expect(results.map((r) => r.statusCode).sort(), results.map((r) => r.body).join()).toEqual([201, 409]);
    const closed = await ok(url, body, results[0]!.statusCode === 201 ? 'one' : 'two');
    expect(closed.idempotentReplay).toBe(true);
    expect(closed.journalId).toBeTruthy();
    expect((await preview()).history).toHaveLength(2);
    expect((await preview(otherTenantToken)).history).toEqual([]);
    expect((await get(pl, accountantToken)).json().totals.netIncome).toBe('80.000001');
    const bs = (await get(sheet, accountantToken)).json();
    expect(bs.balanced).toBe(true);
    expect(Number(bs.currentEarnings)).toBe(0);
    expect(bs.totals.equity).toBe('80.000001');
    expect((await post('/api/v1/journals', adminToken, sale, 'late')).statusCode).toBe(422);
    expect(
      (await post('/api/v1/periods/' + periodId + '/reopen', adminToken, { reason: 'Try bypass' }))
        .statusCode,
    ).toBe(409);
    expect(
      (
        await post(
          '/api/v1/journals/' + closed.journalId + '/reverse',
          adminToken,
          { businessDate: '2026-01-01', reason: 'Try bypass' },
          'bypass',
        )
      ).statusCode,
    ).toBe(409);
  });
  it('reverses the close under control, then closes a loss with a new snapshot', async () => {
    const closed = await preview();
    const reopened = await ok(url, command(closed.version, 'reopen'), 'reopen');
    expect(reopened.journalId).toBeTruthy();
    expect((await preview()).history[0].reversalId).toBe(reopened.journalId);
    await ok(
      '/api/v1/journals',
      {
        ...sale,
        lines: [
          { description: null, accountId: seedIds.expenseA, debit: '90', credit: '0' },
          { description: null, accountId: seedIds.cashA, debit: '0', credit: '90' },
        ],
      },
      'extra-cost',
    );
    const loss = await preview();
    expect(loss.net).toBe('-9.999999');
    expect(loss.lines[0]).toMatchObject({ code: '3100', debit: '9.999999' });
    await ok(url, command(loss.version), 'close-again');
    expect((await get(pl, auditorToken)).json().totals.netIncome).toBe('-9.999999');
    expect((await preview()).history).toHaveLength(3);
    expect(
      (await migrationPool.query("SELECT * FROM audit.audit_events WHERE action LIKE 'finance.year.%'"))
        .rowCount,
    ).toBe(5);
    expect(
      (await migrationPool.query("SELECT * FROM events.outbox WHERE event_type LIKE 'finance.year.%'"))
        .rowCount,
    ).toBe(5);
  });
});
