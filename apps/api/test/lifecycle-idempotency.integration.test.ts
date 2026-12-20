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
  accountantToken = await developmentToken('dev-accountant@example.test');
  adminToken = await developmentToken('dev-admin@example.test');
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

function post(
  url: string,
  token: string,
  payload?: Record<string, unknown>,
  idempotencyKey?: string,
) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (idempotencyKey !== undefined) headers['idempotency-key'] = idempotencyKey;
  return server.inject({
    method: 'POST',
    url,
    headers,
    ...(payload === undefined ? {} : { payload }),
  });
}

async function recordCount(key: string) {
  return (
    await migrationPool.query(
      'SELECT count(*)::int AS n FROM platform.idempotency_records WHERE idempotency_key = $1',
      [key],
    )
  ).rows[0].n;
}

const customerBody = {
  code: 'IDEM-CUST',
  name: 'Idempotency Customer',
  email: null,
  paymentTermsDays: 30,
};

describe('Lifecycle idempotency', () => {
  it('replays master-data creation and rejects a reused key with a different body', async () => {
    const first = await post('/api/v1/sales/customers', accountantToken, customerBody, 'cust-1');
    expect(first.statusCode, first.body).toBe(201);
    const created = first.json();
    expect(created.idempotentReplay).toBeUndefined();

    const replay = await post('/api/v1/sales/customers', accountantToken, customerBody, 'cust-1');
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json().id).toBe(created.id);
    expect(replay.json().idempotentReplay).toBe(true);

    const conflict = await post(
      '/api/v1/sales/customers',
      accountantToken,
      { ...customerBody, name: 'Different' },
      'cust-1',
    );
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe('IDEMPOTENCY_CONFLICT');

    // Without a key the natural unique code still protects duplicates.
    const noKey = await post('/api/v1/sales/customers', accountantToken, customerBody);
    expect(noKey.statusCode).toBe(409);
    expect(noKey.json().code).toBe('CUSTOMER_EXISTS');
  });

  it('replays approve and cancel instead of returning status conflicts on retry', async () => {
    const order = await post(
      '/api/v1/sales/sales-orders',
      accountantToken,
      {
        customerId: seedIds.customerA1,
        businessDate: '2026-12-15',
        expectedDate: null,
        currency: 'INR',
        description: 'Lifecycle idempotency',
        lines: [{ itemId: null, description: 'Service', quantity: '1', unitPrice: '10' }],
      },
      'idem-order',
    );
    expect(order.statusCode, order.body).toBe(201);
    const orderId = order.json().order.id;
    const base = `/api/v1/sales/sales-orders/${orderId}`;

    const approved = await post(`${base}/approve`, accountantToken, undefined, 'approve-1');
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json().status).toBe('approved');
    expect(approved.json().idempotentReplay).toBeUndefined();

    const approveReplay = await post(`${base}/approve`, accountantToken, undefined, 'approve-1');
    expect(approveReplay.statusCode, approveReplay.body).toBe(200);
    expect(approveReplay.json().idempotentReplay).toBe(true);
    expect(approveReplay.json().status).toBe('approved');

    // A different key on an already-approved order is a genuine conflict.
    const approveAgain = await post(`${base}/approve`, accountantToken, undefined, 'approve-2');
    expect(approveAgain.statusCode).toBe(409);

    const cancelled = await post(`${base}/cancel`, accountantToken, { reason: 'No longer needed' }, 'cancel-1');
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json().status).toBe('cancelled');

    const cancelReplay = await post(`${base}/cancel`, accountantToken, { reason: 'No longer needed' }, 'cancel-1');
    expect(cancelReplay.statusCode, cancelReplay.body).toBe(200);
    expect(cancelReplay.json().idempotentReplay).toBe(true);
    expect(cancelReplay.json().status).toBe('cancelled');
  });

  it('replays period transitions and rolls the record back when the transition fails', async () => {
    const created = await post(
      '/api/v1/periods',
      adminToken,
      { fiscalYear: 2028, startDate: '2028-01-01', endDate: '2028-12-31' },
      'period-create',
    );
    expect(created.statusCode, created.body).toBe(201);
    const periodId = created.json().id;

    const createReplay = await post(
      '/api/v1/periods',
      adminToken,
      { fiscalYear: 2028, startDate: '2028-01-01', endDate: '2028-12-31' },
      'period-create',
    );
    expect(createReplay.statusCode, createReplay.body).toBe(201);
    expect(createReplay.json().id).toBe(periodId);
    expect(createReplay.json().idempotentReplay).toBe(true);

    // Hard-close is chronological: use the earliest open period (2026; 2025 is closed).
    const periods = await server.inject({
      method: 'GET',
      url: '/api/v1/periods',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const earliest = periods.json().find((p: { fiscalYear: number }) => p.fiscalYear === 2026);
    const close = `/api/v1/periods/${earliest.id}/close`;
    const closed = await post(close, adminToken, { reason: 'Year complete' }, 'period-close');
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json().status).toBe('hard_closed');

    const closeReplay = await post(close, adminToken, { reason: 'Year complete' }, 'period-close');
    expect(closeReplay.statusCode, closeReplay.body).toBe(200);
    expect(closeReplay.json().idempotentReplay).toBe(true);
    expect(closeReplay.json().status).toBe('hard_closed');

    // A fresh key on an already-closed period fails and must not leave a record.
    const failed = await post(close, adminToken, { reason: 'Try again' }, 'period-close-fail');
    expect(failed.statusCode).toBe(409);
    expect(await recordCount('period-close-fail')).toBe(0);
  });

  it('replays warehouse creation', async () => {
    const body = { code: 'IDEM-WH', name: 'Idempotency Warehouse' };
    const first = await post('/api/v1/inventory/warehouses', accountantToken, body, 'wh-1');
    expect(first.statusCode, first.body).toBe(201);
    const replay = await post('/api/v1/inventory/warehouses', accountantToken, body, 'wh-1');
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json().id).toBe(first.json().id);
    expect(replay.json().idempotentReplay).toBe(true);
  });
});