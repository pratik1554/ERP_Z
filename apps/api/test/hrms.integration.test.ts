import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';
import { startTestDatabase, type TestDatabase } from '@erp/testing';
import { createAppPool, createMigrationPool, createWorkerPool } from '@erp/db';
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

function post(url: string, token: string, payload?: Record<string, unknown>, key?: string) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (key !== undefined) headers['idempotency-key'] = key;
  return server.inject({ method: 'POST', url, headers, ...(payload === undefined ? {} : { payload }) });
}
function patch(url: string, token: string, payload: Record<string, unknown>) {
  return server.inject({ method: 'PATCH', url, headers: { authorization: `Bearer ${token}` }, payload });
}
function get(url: string, token: string) {
  return server.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
}
async function ok(response: ReturnType<typeof post>, status = 201) {
  const resolved = await response;
  expect(resolved.statusCode, resolved.body).toBe(status);
  return JSON.parse(resolved.body);
}

const employeeBody = {
  code: 'EMP-1', name: 'Asha Verma', email: 'asha@example.test', phone: null,
  department: 'Operations', designation: 'Manager', joinedDate: '2026-12-01', monthlyGross: '50000',
};

describe('HR & payroll', () => {
  it('creates employees, enforces unique codes and role checks', async () => {
    expect((await post('/api/v1/hrms/employees', auditorToken, employeeBody, 'emp-denied')).statusCode).toBe(403);
    const created = await ok(post('/api/v1/hrms/employees', accountantToken, employeeBody, 'emp-1'));
    expect(created).toMatchObject({ code: 'EMP-1', monthlyGross: '50000.000000', status: 'active', version: 1 });
    const duplicate = await post('/api/v1/hrms/employees', accountantToken, employeeBody, 'emp-2');
    expect(duplicate.statusCode).toBe(409);
    expect(JSON.parse(duplicate.body).code).toBe('EMPLOYEE_EXISTS');

    const updated = await ok(
      patch(`/api/v1/hrms/employees/${created.id}`, accountantToken, { expectedVersion: 1, monthlyGross: '52000' }),
      200,
    );
    expect(updated).toMatchObject({ monthlyGross: '52000.000000', version: 2 });
    // Restore the round salary for the payroll assertions below.
    await ok(
      patch(`/api/v1/hrms/employees/${created.id}`, accountantToken, { expectedVersion: 2, monthlyGross: '50000' }),
      200,
    );
  });

  it('counts working days on leave and decides requests once', async () => {
    const employees = JSON.parse((await get('/api/v1/hrms/employees', accountantToken)).body);
    const employeeId = employees[0].id;
    // 2026-12-19 (Sat) to 2026-12-20 (Sun) has no working days.
    const invalid = await post('/api/v1/hrms/leave-requests', accountantToken, {
      employeeId, leaveType: 'casual', fromDate: '2026-12-19', toDate: '2026-12-20', reason: 'Weekend trip',
    }, 'leave-bad');
    expect(invalid.statusCode).toBe(422);
    expect(JSON.parse(invalid.body).code).toBe('INVALID_LEAVE_DATES');

    // 2026-12-21 (Mon) to 2026-12-25 (Fri) is five working days.
    const leave = await ok(post('/api/v1/hrms/leave-requests', accountantToken, {
      employeeId, leaveType: 'casual', fromDate: '2026-12-21', toDate: '2026-12-25', reason: 'Family trip',
    }, 'leave-1'));
    expect(leave).toMatchObject({ workdays: 5, status: 'pending' });

    const decided = await ok(post(`/api/v1/hrms/leave-requests/${leave.id}/decide`, accountantToken, {
      decision: 'approve', reason: null,
    }, 'leave-decide'), 200);
    expect(decided.status).toBe('approved');
    const again = await post(`/api/v1/hrms/leave-requests/${leave.id}/decide`, accountantToken, {
      decision: 'reject', reason: null,
    }, 'leave-decide-2');
    expect(again.statusCode).toBe(409);
    expect(JSON.parse(again.body).code).toBe('LEAVE_NOT_PENDING');
  });

  it('generates payroll with statutory deductions and posts one balanced journal', async () => {
    const run = await ok(post('/api/v1/hrms/payroll-runs', accountantToken, { month: '2026-12' }, 'pay-gen'));
    // Gross 50000: PF capped at 1800, ESI 0 (above 21000), PT 200,
    // annualised TDS 0 after the 7 lakh rebate. Net = 48000.
    expect(run).toMatchObject({
      month: '2026-12', status: 'draft',
      grossTotal: '50000.000000', pfTotal: '1800.000000', esiTotal: '0.000000',
      ptTotal: '200.000000', tdsTotal: '0.000000', netTotal: '48000.000000',
    });
    expect(run.payslips).toHaveLength(1);
    expect(run.payslips[0]).toMatchObject({ gross: '50000.000000', pf: '1800.000000', net: '48000.000000' });

    const duplicate = await post('/api/v1/hrms/payroll-runs', accountantToken, { month: '2026-12' }, 'pay-gen-2');
    expect(duplicate.statusCode).toBe(409);
    expect(JSON.parse(duplicate.body).code).toBe('PAYROLL_EXISTS');

    const posted = await ok(post(`/api/v1/hrms/payroll-runs/${run.id}/post`, accountantToken, {
      payDate: '2026-12-31',
    }, 'pay-post'), 200);
    expect(posted.status).toBe('posted');
    expect(posted.journalEntryId).toBeTruthy();

    const lines = await migrationPool.query(
      `SELECT a.code, (l.debit - l.credit)::text AS net FROM finance.journal_lines l
       JOIN finance.accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY a.code`,
      [posted.journalEntryId],
    );
    expect(lines.rows.map((r: { code: string; net: string }) => [r.code, r.net])).toEqual([
      ['1010', '-48000.000000'],
      ['2050', '-1800.000000'],
      ['2070', '-200.000000'],
      ['5400', '50000.000000'],
    ]);

    const again = await post(`/api/v1/hrms/payroll-runs/${run.id}/post`, accountantToken, {
      payDate: '2026-12-31',
    }, 'pay-post-2');
    expect(again.statusCode).toBe(409);
    expect(JSON.parse(again.body).code).toBe('PAYROLL_NOT_POSTABLE');
    expect(
      (await migrationPool.query("SELECT 1 FROM audit.audit_events WHERE action = 'hrms.payroll.posted'")).rowCount,
    ).toBe(1);
  });
});
