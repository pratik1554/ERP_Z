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
let adminToken: string;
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
  adminToken = await developmentToken('dev-admin@example.test');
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

function request(method: 'GET' | 'PATCH' | 'POST', url: string, token: string, payload?: Record<string, unknown>) {
  return server.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload }),
  });
}

describe('Master data maintenance', () => {
  it('updates a customer with optimistic concurrency and audits the change', async () => {
    const before = (await request('GET', '/api/v1/sales/customers', accountantToken)).json()
      .find((c: { id: string }) => c.id === seedIds.customerA1);
    const updated = await request('PATCH', `/api/v1/sales/customers/${seedIds.customerA1}`, accountantToken, {
      expectedVersion: before.version,
      name: 'Bharat Engineering Works (HQ)',
      taxId: '27AAACB1234C1Z5',
      state: 'Maharashtra',
      creditLimit: '250000',
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json()).toMatchObject({
      id: seedIds.customerA1,
      name: 'Bharat Engineering Works (HQ)',
      taxId: '27AAACB1234C1Z5',
      state: 'Maharashtra',
      creditLimit: '250000.000000',
      version: before.version + 1,
    });
    const stale = await request('PATCH', `/api/v1/sales/customers/${seedIds.customerA1}`, accountantToken, {
      expectedVersion: before.version,
      name: 'Stale write',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe('MASTER_VERSION_CONFLICT');
    expect(
      (await migrationPool.query("SELECT 1 FROM audit.audit_events WHERE action='sales.customer.updated'")).rowCount,
    ).toBe(1);
    // Tenants cannot be crossed.
    expect((await request('PATCH', `/api/v1/sales/customers/${seedIds.customerB1}`, accountantToken, {
      expectedVersion: 1,
    })).statusCode).toBe(404);
  });

  it('updates suppliers, items and warehouses', async () => {
    const supplier = (await request('GET', '/api/v1/procurement/suppliers', accountantToken)).json()
      .find((s: { id: string }) => s.id === seedIds.supplierA1);
    const supplierUpdate = await request('PATCH', `/api/v1/procurement/suppliers/${seedIds.supplierA1}`, accountantToken, {
      expectedVersion: supplier.version,
      phone: '+91 22 5555 0101',
      city: 'Mumbai',
    });
    expect(supplierUpdate.statusCode, supplierUpdate.body).toBe(200);
    expect(supplierUpdate.json()).toMatchObject({ phone: '+91 22 5555 0101', city: 'Mumbai' });

    const item = (await request('GET', '/api/v1/inventory/items', accountantToken)).json()
      .find((i: { id: string }) => i.id === seedIds.itemA1);
    const itemUpdate = await request('PATCH', `/api/v1/inventory/items/${seedIds.itemA1}`, accountantToken, {
      expectedVersion: item.version,
      hsnSac: '84821000',
      category: 'Bearings',
      reorderLevel: '25',
    });
    expect(itemUpdate.statusCode, itemUpdate.body).toBe(200);
    expect(itemUpdate.json()).toMatchObject({ hsnSac: '84821000', category: 'Bearings', reorderLevel: '25.000000' });

    const warehouse = (await request('GET', '/api/v1/inventory/warehouses', accountantToken)).json()
      .find((w: { id: string }) => w.id === seedIds.warehouseMainA);
    const warehouseUpdate = await request('PATCH', `/api/v1/inventory/warehouses/${seedIds.warehouseMainA}`, accountantToken, {
      expectedVersion: warehouse.version,
      city: 'Pune',
      state: 'Maharashtra',
    });
    expect(warehouseUpdate.statusCode, warehouseUpdate.body).toBe(200);
    expect(warehouseUpdate.json()).toMatchObject({ city: 'Pune', state: 'Maharashtra' });
  });

  it('manages the chart of accounts for administrators only', async () => {
    const denied = await request('POST', '/api/v1/accounts', accountantToken, {
      code: '1400',
      name: 'Prepaid expenses',
      type: 'asset',
      description: null,
    });
    expect(denied.statusCode).toBe(403);
    const created = await request('POST', '/api/v1/accounts', adminToken, {
      code: '1400',
      name: 'Prepaid expenses',
      type: 'asset',
      description: 'Prepayments carried forward',
    });
    expect(created.statusCode, created.body).toBe(201);
    const account = created.json();
    expect(account).toMatchObject({ code: '1400', type: 'asset', isActive: true, version: 1 });
    const duplicate = await request('POST', '/api/v1/accounts', adminToken, {
      code: '1400',
      name: 'Duplicate',
      type: 'asset',
      description: null,
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().code).toBe('ACCOUNT_EXISTS');
    const renamed = await request('PATCH', `/api/v1/accounts/${account.id}`, adminToken, {
      expectedVersion: account.version,
      name: 'Prepaid expenses and deposits',
    });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json()).toMatchObject({ name: 'Prepaid expenses and deposits', version: 2 });
  });

  it('reads and updates the tenant legal profile with an idempotent replay', async () => {
    const profile = (await request('GET', '/api/v1/tenant', auditorToken)).json();
    expect(profile).toMatchObject({ id: seedIds.tenantA, baseCurrency: 'INR' });
    const body = {
      expectedVersion: profile.version,
      legalName: 'Acme Distribution Pvt Ltd', approvalThreshold: '1500.000000',
      taxId: '27AAACA1234A1Z0',
      addressLine1: '12 Market Road',
      city: 'Pune',
      state: 'Maharashtra',
      postalCode: '411001',
      country: 'IN',
    };
    const updated = await request('PATCH', '/api/v1/tenant', adminToken, body);
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json()).toMatchObject({ legalName: 'Acme Distribution Pvt Ltd', approvalThreshold: '1500.000000', city: 'Pune' });
    const denied = await request('PATCH', '/api/v1/tenant', accountantToken, {
      expectedVersion: updated.json().version,
      legalName: 'Not allowed',
    });
    expect(denied.statusCode).toBe(403);
    const stale = await request('PATCH', '/api/v1/tenant', adminToken, {
      expectedVersion: profile.version,
      legalName: 'Stale',
    });
    expect(stale.statusCode).toBe(409);
  });

  it('exposes no maintenance write to auditors', async () => {
    const item = (await request('GET', '/api/v1/inventory/items', auditorToken)).json()[0];
    const denied = await request('PATCH', `/api/v1/inventory/items/${item.id}`, auditorToken, {
      expectedVersion: item.version,
      name: 'Auditor edit',
    });
    expect(denied.statusCode).toBe(403);
  });
});