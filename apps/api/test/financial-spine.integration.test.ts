import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, createHmac, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { verifyEvidence } from '@erp/platform';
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
  AuditCheckpointDetail,
  AuditEvent,
  AuditIntegrity,
  BalanceSheet,
  FiscalPeriod,
  PostJournalResponse,
  ProfitAndLoss,
  TrialBalance,
} from '@erp/contracts';
import { compareMoney, mapDatabaseError } from '@erp/kernel';
import { AppModule } from '../src/app.module.js';

let database: TestDatabase;
let app: NestFastifyApplication;
let server: FastifyInstance;
let appPool: Pool;
let workerPool: Pool;
let migrationPool: Pool;
let accountantToken: string;
let adminToken: string;
let auditorToken: string;
let otherTenantToken: string;
let journalId: string;
let outboxEventId: string;
let checkpointSignature: string;

const journalBody = {
  businessDate: '2026-12-15',
  description: 'Cash sale',
  currency: 'INR',
  lines: [
    { accountId: seedIds.cashA, debit: '100.00', credit: '0', description: 'Cash receipt' },
    { accountId: seedIds.revenueA, debit: '0', credit: '100.00', description: 'Revenue' },
  ],
};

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

async function postJournal(token: string, key: string, body: Record<string, unknown> = journalBody) {
  return server.inject({
    method: 'POST',
    url: '/api/v1/journals',
    headers: {
      authorization: `Bearer ${token}`,
      'idempotency-key': key,
    },
    payload: body,
  });
}

describe('financial spine', () => {
  it('exposes public health and protects financial routes', async () => {
    const health = await server.inject({ method: 'GET', url: '/api/v1/health' });
    expect(health.statusCode).toBe(200);

    const unauthenticated = await server.inject({ method: 'GET', url: '/api/v1/accounts' });
    expect(unauthenticated.statusCode).toBe(401);
    expect(JSON.parse(unauthenticated.body).code).toBe('BEARER_TOKEN_REQUIRED');
  });

  it('posts a balanced journal and replays the same response idempotently', async () => {
    const first = await postJournal(accountantToken, 'journal-100');
    expect(first.statusCode).toBe(201);
    const posted = JSON.parse(first.body) as PostJournalResponse;
    expect(posted.journal.entryNumber).toBe(1);
    expect(posted.idempotentReplay).toBe(false);
    journalId = posted.journal.id;
    outboxEventId = posted.outboxEventId;

    const replay = await postJournal(accountantToken, 'journal-100');
    expect(replay.statusCode).toBe(201);
    const replayed = JSON.parse(replay.body) as PostJournalResponse;
    expect(replayed.journal.id).toBe(journalId);
    expect(replayed.idempotentReplay).toBe(true);

    const conflict = await postJournal(accountantToken, 'journal-100', {
      ...journalBody,
      description: 'Changed request',
    });
    expect(conflict.statusCode).toBe(409);
    expect(JSON.parse(conflict.body).code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('rejects unbalanced entries, numeric money, and closed periods without consuming a number', async () => {
    const unbalanced = await postJournal(accountantToken, 'journal-unbalanced', {
      ...journalBody,
      lines: [journalBody.lines[0], { ...journalBody.lines[1], credit: '99.00' }],
    });
    expect(unbalanced.statusCode).toBe(422);
    expect(JSON.parse(unbalanced.body).code).toBe('UNBALANCED_JOURNAL');

    const numericMoney = await postJournal(accountantToken, 'journal-numeric-money', {
      ...journalBody,
      lines: [{ ...journalBody.lines[0], debit: 100 }, journalBody.lines[1]],
    });
    expect(numericMoney.statusCode).toBe(400);
    expect(JSON.parse(numericMoney.body).code).toBe('VALIDATION_FAILED');

    const closed = await postJournal(accountantToken, 'journal-closed', {
      ...journalBody,
      businessDate: '2025-12-31',
    });
    expect(closed.statusCode).toBe(422);
    expect(JSON.parse(closed.body).code).toBe('CLOSED_PERIOD');
  });

  it('reverses by creating a linked entry and returns the trial balance to zero', async () => {
    const before = await server.inject({
      method: 'GET',
      url: '/api/v1/trial-balance?asOf=2026-12-31',
      headers: { authorization: `Bearer ${accountantToken}` },
    });
    expect(before.statusCode).toBe(200);
    expect((JSON.parse(before.body) as TrialBalance).totals.debit).toBe('100.000000');

    const reversal = await server.inject({
      method: 'POST',
      url: `/api/v1/journals/${journalId}/reverse`,
      headers: {
        authorization: `Bearer ${accountantToken}`,
        'idempotency-key': 'reversal-100',
      },
      payload: { businessDate: '2026-12-16', reason: 'Walking-skeleton reversal' },
    });
    expect(reversal.statusCode).toBe(201);
    const reversed = JSON.parse(reversal.body) as PostJournalResponse;
    expect(reversed.journal.entryNumber).toBe(2);
    expect(reversed.journal.reversesEntryId).toBe(journalId);

    const original = await server.inject({
      method: 'GET',
      url: `/api/v1/journals/${journalId}`,
      headers: { authorization: `Bearer ${accountantToken}` },
    });
    expect(original.statusCode).toBe(200);
    expect(JSON.parse(original.body).reversesEntryId).toBeNull();

    const after = await server.inject({
      method: 'GET',
      url: '/api/v1/trial-balance?asOf=2026-12-31',
      headers: { authorization: `Bearer ${accountantToken}` },
    });
    const trialBalance = JSON.parse(after.body) as TrialBalance;
    expect(trialBalance.balanced).toBe(true);
    expect(trialBalance.totals.debit).toBe('200.000000');
    expect(trialBalance.totals.credit).toBe('200.000000');
    expect(compareMoney(trialBalance.rows.find((row) => row.code === '1000')!.balance, '0')).toBe(0);
    expect(compareMoney(trialBalance.rows.find((row) => row.code === '4000')!.balance, '0')).toBe(0);
  });

  it('lists journals with date filters and tenant isolation', async () => {
    const all = await server.inject({
      method: 'GET',
      url: '/api/v1/journals',
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    expect(all.statusCode).toBe(200);
    const journals = JSON.parse(all.body) as Array<{
      entryNumber: number;
      reversesEntryId: string | null;
      lines: Array<{ debit: string; credit: string }>;
    }>;
    expect(journals).toHaveLength(2);
    expect(journals[0]?.entryNumber).toBe(2);
    expect(journals[0]?.reversesEntryId).toBe(journalId);
    expect(journals[1]?.entryNumber).toBe(1);
    expect(journals[1]?.lines[0]?.debit).toBe('100.000000');

    const filtered = await server.inject({
      method: 'GET',
      url: '/api/v1/journals?from=2026-12-16&to=2026-12-16&limit=1',
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    expect(filtered.statusCode).toBe(200);
    const filteredJournals = JSON.parse(filtered.body) as Array<{ entryNumber: number }>;
    expect(filteredJournals).toHaveLength(1);
    expect(filteredJournals[0]?.entryNumber).toBe(2);

    const otherTenant = await server.inject({
      method: 'GET',
      url: '/api/v1/journals',
      headers: { authorization: `Bearer ${otherTenantToken}` },
    });
    expect(otherTenant.statusCode).toBe(200);
    expect(JSON.parse(otherTenant.body)).toEqual([]);
  });

  it('denies tenant switching without membership and cross-tenant journal reads', async () => {
    const switched = await server.inject({
      method: 'GET',
      url: '/api/v1/accounts',
      headers: {
        authorization: `Bearer ${accountantToken}`,
        'x-tenant-id': seedIds.tenantB,
      },
    });
    expect(switched.statusCode).toBe(403);
    expect(JSON.parse(switched.body).code).toBe('TENANT_ACCESS_DENIED');

    const crossTenantRead = await server.inject({
      method: 'GET',
      url: `/api/v1/journals/${journalId}`,
      headers: { authorization: `Bearer ${otherTenantToken}` },
    });
    expect(crossTenantRead.statusCode).toBe(404);

    await withTenantTransaction(appPool, seedIds.tenantB, async (client) => {
      const result = await client.query('SELECT id FROM finance.journal_entries WHERE id = $1', [journalId]);
      expect(result.rows).toHaveLength(0);
    });
  });

  it('enforces write roles and auditor-only audit reads', async () => {
    const auditorWrite = await postJournal(auditorToken, 'auditor-write');
    expect(auditorWrite.statusCode).toBe(403);
    expect(JSON.parse(auditorWrite.body).code).toBe('ROLE_REQUIRED');

    const accountantAudit = await server.inject({
      method: 'GET',
      url: '/api/v1/audit-events',
      headers: { authorization: `Bearer ${accountantToken}` },
    });
    expect(accountantAudit.statusCode).toBe(403);

    const auditorRead = await server.inject({
      method: 'GET',
      url: '/api/v1/audit-events',
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    expect(auditorRead.statusCode).toBe(200);
    expect(JSON.parse(auditorRead.body).length).toBeGreaterThanOrEqual(2);
  });

  it('denies direct audit mutation and detects tampering through verification', async () => {
    await expect(
      withTenantTransaction(appPool, seedIds.tenantA, async (client) => {
        await client.query('UPDATE audit.audit_events SET reason = $1', ['forbidden']);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // The append-only trigger holds even for the role that owns the tables.
    const appendOnly = { code: 'P0001', message: 'AUDIT_EVENTS_APPEND_ONLY' };
    await expect(
      migrationPool.query("UPDATE audit.audit_events SET reason = 'forbidden'"),
    ).rejects.toMatchObject(appendOnly);
    await expect(migrationPool.query('DELETE FROM audit.audit_events')).rejects.toMatchObject(appendOnly);
    await expect(migrationPool.query('TRUNCATE audit.audit_events')).rejects.toMatchObject(appendOnly);

    const whileTriggerDisabled = async (statement: () => Promise<unknown>) => {
      await migrationPool.query('ALTER TABLE audit.audit_events DISABLE TRIGGER audit_events_append_only');
      try {
        await statement();
      } finally {
        await migrationPool.query('ALTER TABLE audit.audit_events ENABLE TRIGGER audit_events_append_only');
      }
    };
    const setFirstReason = (reason: string) =>
      migrationPool.query(
        'UPDATE audit.audit_events SET reason = $1 WHERE id = (SELECT id FROM audit.audit_events ORDER BY occurred_at LIMIT 1)',
        [reason],
      );

    const original = await migrationPool.query(
      'SELECT reason FROM audit.audit_events ORDER BY occurred_at LIMIT 1',
    );
    const originalReason = original.rows[0]?.reason;
    await whileTriggerDisabled(() => setFirstReason('tampered'));

    const tampered = await withTenantTransaction(appPool, seedIds.tenantA, async (client) => {
      const result = await client.query('SELECT audit.verify_tenant($1) AS result', [seedIds.tenantA]);
      return result.rows[0]?.result;
    });
    expect(tampered.valid).toBe(false);

    await whileTriggerDisabled(() => setFirstReason(originalReason));
    const restored = await withTenantTransaction(appPool, seedIds.tenantA, async (client) => {
      const result = await client.query('SELECT audit.verify_tenant($1) AS result', [seedIds.tenantA]);
      return result.rows[0]?.result;
    });
    expect(restored.valid).toBe(true);
  });

  it('verifies the audit chain through the auditor endpoint', async () => {
    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/audit/verify',
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).valid).toBe(true);
    expect(JSON.parse(response.body).checkedEvents).toBeGreaterThanOrEqual(2);
  });

  it('serializes concurrent duplicate submissions into one journal', async () => {
    const body = { ...journalBody, description: 'Concurrent sale' };
    const [left, right] = await Promise.all([
      postJournal(accountantToken, 'concurrent-journal', body),
      postJournal(accountantToken, 'concurrent-journal', body),
    ]);
    expect(left.statusCode).toBe(201);
    expect(right.statusCode).toBe(201);
    const leftBody = JSON.parse(left.body) as PostJournalResponse;
    const rightBody = JSON.parse(right.body) as PostJournalResponse;
    expect(leftBody.journal.id).toBe(rightBody.journal.id);
    expect(leftBody.idempotentReplay || rightBody.idempotentReplay).toBe(true);

    const result = await migrationPool.query(
      'SELECT count(*)::integer AS count FROM finance.journal_entries WHERE description = $1',
      ['Concurrent sale'],
    );
    expect(result.rows[0]?.count).toBe(1);
  });

  it('keeps journal numbering gapless and the audit chain valid under concurrent posting', async () => {
    const responses = await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        postJournal(accountantToken, `concurrent-distinct-${index}`, {
          ...journalBody,
          description: `Concurrent distinct ${index}`,
          // Alternating directions keep account balances unchanged for later tests.
          lines:
            index % 2 === 0
              ? journalBody.lines
              : [
                  { accountId: seedIds.revenueA, debit: '100.00', credit: '0', description: 'Revenue' },
                  { accountId: seedIds.cashA, debit: '0', credit: '100.00', description: 'Cash receipt' },
                ],
        }),
      ),
    );
    expect(responses.every((response) => response.statusCode === 201)).toBe(true);

    const numbering = await migrationPool.query(
      `SELECT count(*)::integer AS entries, min(entry_number)::integer AS first,
              max(entry_number)::integer AS last
       FROM finance.journal_entries WHERE tenant_id = $1 AND fiscal_year = 2026`,
      [seedIds.tenantA],
    );
    expect(numbering.rows[0]?.last - numbering.rows[0]?.first + 1).toBe(numbering.rows[0]?.entries);

    const chain = await withTenantTransaction(appPool, seedIds.tenantA, async (client) => {
      const result = await client.query('SELECT audit.verify_tenant($1) AS result', [seedIds.tenantA]);
      return result.rows[0]?.result;
    });
    expect(chain.valid).toBe(true);
  });

  it('fails fast with a retryable error when a write waits on a busy audit stream', async () => {
    const settings = await appPool.query(
      `SELECT current_setting('lock_timeout') AS lock_timeout,
              current_setting('idle_in_transaction_session_timeout') AS idle_timeout,
              current_setting('statement_timeout')::interval::text AS statement_timeout`,
    );
    expect(settings.rows[0]).toEqual({
      lock_timeout: '5s',
      idle_timeout: '30s',
      statement_timeout: '00:01:00',
    });

    let busyError: unknown;
    const blocker = await migrationPool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        `INSERT INTO audit.audit_streams (tenant_id, stream_date)
         VALUES ($1, (now() AT TIME ZONE 'UTC')::date) ON CONFLICT DO NOTHING`,
        [seedIds.tenantA],
      );
      await blocker.query(
        `SELECT 1 FROM audit.audit_streams
         WHERE tenant_id = $1 AND stream_date = (now() AT TIME ZONE 'UTC')::date
         FOR UPDATE`,
        [seedIds.tenantA],
      );

      const client = await appPool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '200ms'");
        await client.query('SELECT set_config($1, $2, true)', ['app.tenant_id', seedIds.tenantA]);
        await client
          .query(
            `SELECT finance.post_journal(
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, NULL, NULL, $12, $13
           )`,
            [
              randomUUID(),
              randomUUID(),
              randomUUID(),
              seedIds.tenantA,
              seedIds.accountant,
              `busy-${randomUUID()}`,
              '0'.repeat(64),
              '2026-12-15',
              'Busy journal',
              'INR',
              JSON.stringify([
                { account_id: seedIds.cashA, debit: '100.00', credit: '0', description: 'Cash receipt' },
                { account_id: seedIds.revenueA, debit: '0', credit: '100.00', description: 'Revenue' },
              ]),
              randomUUID(),
              randomUUID(),
            ],
          )
          .catch((error: unknown) => {
            busyError = error;
          });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }

    expect(busyError).toMatchObject({ code: '55P03' });
    let mapped: unknown;
    try {
      mapDatabaseError(busyError);
    } catch (error) {
      mapped = error;
    }
    expect(mapped).toMatchObject({ status: 503, code: 'DATABASE_BUSY' });
  });

  it('claims and marks outbox events through the worker role', async () => {
    await withTransaction(workerPool, async (client) => {
      const result = await client.query('SELECT * FROM events.claim_outbox_batch($1)', [10]);
      expect(result.rows.length).toBeGreaterThanOrEqual(2);
      expect(result.rows.some((row) => row.id === outboxEventId)).toBe(true);
      for (const row of result.rows) {
        await client.query('SELECT events.mark_outbox_published($1)', [row.id]);
      }
    });

    const result = await migrationPool.query(
      'SELECT count(*)::integer AS count FROM events.outbox WHERE published_at IS NOT NULL',
    );
    expect(result.rows[0]?.count).toBeGreaterThanOrEqual(2);
  });

  it('produces profit and loss and balance sheet statements from posted movements', async () => {
    const expense = await postJournal(accountantToken, 'expense-100', {
      businessDate: '2026-12-16',
      description: 'Software expense',
      currency: 'INR',
      lines: [
        { accountId: seedIds.expenseA, debit: '40.00', credit: '0', description: 'Expense' },
        { accountId: seedIds.cashA, debit: '0', credit: '40.00', description: 'Cash payment' },
      ],
    });
    expect(expense.statusCode).toBe(201);

    const profitAndLossResponse = await server.inject({
      method: 'GET',
      url: '/api/v1/reports/profit-and-loss?from=2026-01-01&to=2026-12-31',
      headers: { authorization: `Bearer ${accountantToken}` },
    });
    expect(profitAndLossResponse.statusCode).toBe(200);
    const profitAndLoss = JSON.parse(profitAndLossResponse.body) as ProfitAndLoss;
    expect(profitAndLoss.currency).toBe('INR');
    expect(profitAndLoss.totals.revenue).toBe('100.000000');
    expect(profitAndLoss.totals.expenses).toBe('40.000000');
    expect(profitAndLoss.totals.netIncome).toBe('60.000000');
    expect(profitAndLoss.revenue.find((row) => row.code === '4000')?.amount).toBe('100.000000');
    expect(profitAndLoss.expenses.find((row) => row.code === '5000')?.amount).toBe('40.000000');

    const balanceSheetResponse = await server.inject({
      method: 'GET',
      url: '/api/v1/reports/balance-sheet?asOf=2026-12-31',
      headers: { authorization: `Bearer ${accountantToken}` },
    });
    expect(balanceSheetResponse.statusCode).toBe(200);
    const balanceSheet = JSON.parse(balanceSheetResponse.body) as BalanceSheet;
    expect(balanceSheet.totals.assets).toBe('60.000000');
    expect(balanceSheet.currentEarnings).toBe('60.000000');
    expect(balanceSheet.totals.liabilitiesAndEquity).toBe('60.000000');
    expect(balanceSheet.assets.find((row) => row.code === '1000')?.amount).toBe('60.000000');
    expect(balanceSheet.balanced).toBe(true);

    const invalidRange = await server.inject({
      method: 'GET',
      url: '/api/v1/reports/profit-and-loss?from=2026-12-31&to=2026-01-01',
      headers: { authorization: `Bearer ${accountantToken}` },
    });
    expect(invalidRange.statusCode).toBe(400);
    expect(JSON.parse(invalidRange.body).code).toBe('VALIDATION_FAILED');
  });

  it('uses historical rates for P&L and the closing rate for balances without changing base postings', async () => {
    const read = (path: string, token = auditorToken) =>
      server.inject({
        method: 'GET',
        url: '/api/v1/reports/' + path,
        headers: { authorization: 'Bearer ' + token },
      });
    const save = (date: string, rate: string, key: string, token = adminToken) =>
      server.inject({
        method: 'POST',
        url: '/api/v1/reports/rates',
        headers: { authorization: 'Bearer ' + token, 'idempotency-key': key },
        payload: { currency: 'USD', effectiveFrom: date, rate, source: 'Test schedule' },
      });
    const income = 'profit-and-loss?from=2026-01-01&to=2026-12-31&currency=USD';
    const balance = 'balance-sheet?asOf=2026-12-31&currency=USD';
    expect((await save('2026-12-16', '0.02', 'fx-denied', accountantToken)).statusCode).toBe(403);
    expect((await save('2026-12-16', '0', 'fx-zero')).statusCode).toBe(400);
    const saved = await save('2026-12-16', '0.02', 'fx-close');
    expect(saved.statusCode, saved.body).toBe(201);
    expect((await save('2026-12-16', '0.02', 'fx-close')).json().idempotentReplay).toBe(true);
    expect((await save('2026-12-16', '0.03', 'fx-close')).statusCode).toBe(409);
    expect((await read(income)).json().code).toBe('REPORTING_RATE_MISSING');
    expect((await save('2026-01-01', '0.01', 'fx-start')).statusCode).toBe(201);
    const pnl = await read(income);
    expect(pnl.statusCode, pnl.body).toBe(200);
    // Two sales of 100 at .01 and one next-day reversal of 100 at .02.
    const firstDay = await read(income.replace('to=2026-12-31', 'to=2026-12-15'));
    expect(firstDay.json().totals.revenue).toBe('2.000000');
    expect(pnl.json()).toMatchObject({
      currency: 'USD',
      baseCurrency: 'INR',
      rateMethod: 'posting-date',
      totals: { revenue: '0.000000', expenses: '0.800000', netIncome: '-0.800000' },
    });
    expect(pnl.json().rates).toHaveLength(2);
    expect((await read(balance)).json()).toMatchObject({
      currency: 'USD',
      rateMethod: 'closing',
      balanced: true,
      currentEarnings: '1.200000',
      totals: { assets: '1.200000' },
    });
    expect((await read('rates', otherTenantToken)).json().rates).toEqual([]);
    expect((await read(balance, otherTenantToken)).statusCode).toBe(422);
    expect((await save('2026-12-16', '0.021', 'fx-revision')).statusCode).toBe(201);
    expect((await read(balance)).json().totals.assets).toBe('1.260000');
    expect((await read('rates')).json().rates).toHaveLength(3);
    expect((await read('balance-sheet?asOf=2026-12-31')).json().totals.assets).toBe('60.000000');
  });

  it('manages fiscal periods with audited admin controls', async () => {
    const create = await server.inject({
      method: 'POST',
      url: '/api/v1/periods',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { fiscalYear: 2028, startDate: '2028-01-01', endDate: '2028-12-31' },
    });
    expect(create.statusCode).toBe(201);
    const created = JSON.parse(create.body) as FiscalPeriod;
    expect(created.status).toBe('open');

    const overlap = await server.inject({
      method: 'POST',
      url: '/api/v1/periods',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { fiscalYear: 2028, startDate: '2028-06-01', endDate: '2028-12-31' },
    });
    expect(overlap.statusCode).toBe(409);
    expect(JSON.parse(overlap.body).code).toBe('PERIOD_OVERLAP');

    const deniedCreate = await server.inject({
      method: 'POST',
      url: '/api/v1/periods',
      headers: { authorization: `Bearer ${accountantToken}` },
      payload: { fiscalYear: 2029, startDate: '2029-01-01', endDate: '2029-12-31' },
    });
    expect(deniedCreate.statusCode).toBe(403);
    expect(JSON.parse(deniedCreate.body).code).toBe('ROLE_REQUIRED');

    const newYearJournal = await postJournal(accountantToken, 'period-2028-1', {
      ...journalBody,
      businessDate: '2028-06-15',
    });
    expect(newYearJournal.statusCode).toBe(201);

    const periodsResponse = await server.inject({
      method: 'GET',
      url: '/api/v1/periods',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(periodsResponse.statusCode).toBe(200);
    const periods = JSON.parse(periodsResponse.body) as FiscalPeriod[];
    const period2026 = periods.find(
      (period) => period.fiscalYear === 2026 && period.startDate === '2026-01-01',
    );
    const period2027 = periods.find(
      (period) => period.fiscalYear === 2027 && period.startDate === '2027-01-01',
    );
    expect(period2026).toBeDefined();
    expect(period2027).toBeDefined();

    const close2026 = await periodAction(adminToken, period2026!.id, 'close', 'Close fiscal year 2026');
    expect(close2026.statusCode).toBe(200);
    expect((JSON.parse(close2026.body) as FiscalPeriod).status).toBe('hard_closed');

    const closedPosting = await postJournal(accountantToken, 'period-2026-closed', {
      ...journalBody,
      businessDate: '2026-12-20',
    });
    expect(closedPosting.statusCode).toBe(422);
    expect(JSON.parse(closedPosting.body).code).toBe('CLOSED_PERIOD');

    const reopen2026 = await periodAction(adminToken, period2026!.id, 'reopen', 'Reopen for correction');
    expect(reopen2026.statusCode).toBe(200);
    const reopenedPosting = await postJournal(accountantToken, 'period-2026-reopened', {
      ...journalBody,
      businessDate: '2026-12-20',
    });
    expect(reopenedPosting.statusCode).toBe(201);

    const closeAgain = await periodAction(
      adminToken,
      period2026!.id,
      'close',
      'Close fiscal year 2026 again',
    );
    expect(closeAgain.statusCode).toBe(200);
    const close2027 = await periodAction(adminToken, period2027!.id, 'close', 'Close fiscal year 2027');
    expect(close2027.statusCode).toBe(200);

    const blockedReopen = await periodAction(adminToken, period2026!.id, 'reopen', 'Attempt early reopen');
    expect(blockedReopen.statusCode).toBe(422);
    expect(JSON.parse(blockedReopen.body).code).toBe('LATER_PERIOD_CLOSED');

    const reopen2027 = await periodAction(adminToken, period2027!.id, 'reopen', 'Reopen 2027');
    expect(reopen2027.statusCode).toBe(200);
    const reopenEarlier = await periodAction(adminToken, period2026!.id, 'reopen', 'Reopen 2026 after 2027');
    expect(reopenEarlier.statusCode).toBe(200);

    const blockedClose = await periodAction(
      adminToken,
      period2027!.id,
      'close',
      'Attempt out-of-order close',
    );
    expect(blockedClose.statusCode).toBe(422);
    expect(JSON.parse(blockedClose.body).code).toBe('EARLIER_PERIOD_OPEN');

    const deniedClose = await periodAction(accountantToken, period2026!.id, 'close', 'Accountant attempt');
    expect(deniedClose.statusCode).toBe(403);
    expect(JSON.parse(deniedClose.body).code).toBe('ROLE_REQUIRED');

    const periodAudit = await server.inject({
      method: 'GET',
      url: '/api/v1/audit-events?action=finance.period&limit=100',
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    expect(periodAudit.statusCode).toBe(200);
    const periodEvents = JSON.parse(periodAudit.body) as AuditEvent[];
    expect(periodEvents.length).toBeGreaterThanOrEqual(5);
    expect(periodEvents.every((event) => event.action.startsWith('finance.period.'))).toBe(true);
  });

  it('creates signed audit checkpoints and verifies the anchored chain', async () => {
    const initialIntegrity = await getIntegrity(adminToken);
    expect(initialIntegrity.valid).toBe(true);
    expect(initialIntegrity.checkpoints.checked).toBe(0);
    expect(initialIntegrity.checkpoints.signatureValid).toBe(true);

    const denied = await createCheckpoint(accountantToken, 'Accountant checkpoint attempt');
    expect(denied.statusCode).toBe(403);
    expect(JSON.parse(denied.body).code).toBe('ROLE_REQUIRED');

    const created = await createCheckpoint(adminToken, 'Month-end checkpoint');
    expect(created.statusCode).toBe(201);
    const first = JSON.parse(created.body) as AuditCheckpointDetail;
    checkpointSignature = first.signature;
    expect(first.checkpointNo).toBe(1);
    expect(first.previousCheckpointHash).toBe('');
    expect(first.algorithm).toBe('hmac-sha256');
    expect(first.streamCount).toBeGreaterThanOrEqual(1);
    expect(first.eventCount).toBeGreaterThanOrEqual(1);

    const material = first.canonicalText + first.previousCheckpointHash;
    expect(createHash('sha256').update(material).digest('hex')).toBe(first.checkpointHash);
    expect(createHmac('sha256', process.env.AUDIT_CHECKPOINT_SECRET!).update(material).digest('hex')).toBe(
      first.signature,
    );

    const list = await server.inject({
      method: 'GET',
      url: '/api/v1/audit/checkpoints',
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    expect(list.statusCode).toBe(200);
    const checkpoints = JSON.parse(list.body) as Array<{ id: string; checkpointNo: number }>;
    expect(checkpoints.some((checkpoint) => checkpoint.id === first.id)).toBe(true);

    const detail = await server.inject({
      method: 'GET',
      url: `/api/v1/audit/checkpoints/${first.id}`,
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    expect(detail.statusCode).toBe(200);
    expect((JSON.parse(detail.body) as AuditCheckpointDetail).canonicalText).toBe(first.canonicalText);

    const integrity = await getIntegrity(auditorToken);
    expect(integrity.valid).toBe(true);
    expect(integrity.events.valid).toBe(true);
    expect(integrity.checkpoints.checked).toBe(1);
    expect(integrity.checkpoints.signatureValid).toBe(true);

    const second = await createCheckpoint(adminToken, 'Control checkpoint two');
    expect(second.statusCode).toBe(201);
    const secondCheckpoint = JSON.parse(second.body) as AuditCheckpointDetail;
    expect(secondCheckpoint.checkpointNo).toBe(2);
    expect(secondCheckpoint.previousCheckpointHash).toBe(first.checkpointHash);

    await migrationPool.query('ALTER TABLE audit.checkpoints DISABLE TRIGGER audit_checkpoints_append_only');
    try {
      await migrationPool.query('UPDATE audit.checkpoints SET signature = $1 WHERE id = $2', [
        '0'.repeat(64),
        first.id,
      ]);
    } finally {
      await migrationPool.query('ALTER TABLE audit.checkpoints ENABLE TRIGGER audit_checkpoints_append_only');
    }

    const tampered = await getIntegrity(adminToken);
    expect(tampered.valid).toBe(false);
    expect(tampered.checkpoints.signatureValid).toBe(false);
    expect(tampered.checkpoints.reason).toBe('CHECKPOINT_SIGNATURE_MISMATCH');

    await migrationPool.query('ALTER TABLE audit.checkpoints DISABLE TRIGGER audit_checkpoints_append_only');
    try {
      await migrationPool.query('UPDATE audit.checkpoints SET signature = $1 WHERE id = $2', [
        checkpointSignature,
        first.id,
      ]);
    } finally {
      await migrationPool.query('ALTER TABLE audit.checkpoints ENABLE TRIGGER audit_checkpoints_append_only');
    }

    const restored = await getIntegrity(adminToken);
    expect(restored.valid).toBe(true);
    expect(restored.checkpoints.signatureValid).toBe(true);
    expect(restored.checkpoints.checked).toBe(2);

    await expect(
      withTenantTransaction(appPool, seedIds.tenantA, async (client) => {
        await client.query('UPDATE audit.checkpoints SET reason = $1', ['forbidden']);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTransaction(appPool, seedIds.tenantA, async (client) => {
        await client.query('DELETE FROM audit.checkpoints');
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(migrationPool.query('TRUNCATE audit.checkpoints')).rejects.toMatchObject({
      code: 'P0001',
      message: 'AUDIT_CHECKPOINT_APPEND_ONLY',
    });

    const crossTenant = await server.inject({
      method: 'GET',
      url: `/api/v1/audit/checkpoints/${first.id}`,
      headers: { authorization: `Bearer ${otherTenantToken}` },
    });
    expect(crossTenant.statusCode).toBe(404);
  });

  it('serves bounded and filtered audit event queries', async () => {
    const checkpointEvents = await server.inject({
      method: 'GET',
      url: '/api/v1/audit-events?action=audit.checkpoint&limit=1',
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    expect(checkpointEvents.statusCode).toBe(200);
    const events = JSON.parse(checkpointEvents.body) as AuditEvent[];
    expect(events).toHaveLength(1);
    expect(events[0]?.action.startsWith('audit.checkpoint.')).toBe(true);
  });

  it('exports only the signed checkpoint prefix and verifies it with a separately trusted key', async () => {
    const checkpoint = (
      await createCheckpoint(adminToken, 'Independent evidence')
    ).json<AuditCheckpointDetail>();
    const path = `/audit/checkpoints/${checkpoint.id}/export`;
    expect((await request('POST', path, accountantToken)).statusCode).toBe(403);
    expect((await request('POST', path, otherTenantToken)).statusCode).toBe(404);
    const exported = await request('POST', path, auditorToken);
    expect(exported.statusCode).toBe(201);
    const key = (await request('GET', '/audit/public-key', auditorToken)).json().pem;
    const file = exported.json();
    expect(verifyEvidence(file, key)).toMatchObject({
      events: checkpoint.eventCount,
      head: checkpoint.checkpointHash,
      tenant: seedIds.tenantA,
    });
    expect(() => verifyEvidence({ ...file, payload: file.payload + ' ' }, key)).toThrow();
    const wrong = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString();
    expect(() => verifyEvidence(file, wrong)).toThrow();
    expect((await getIntegrity(adminToken)).archive).toBe('unconfigured');
    expect((await request('POST', '/audit/archive', adminToken)).statusCode).toBe(503);
  });

  it('enforces tenant administration, one-time enrollment, role changes, suspension and session revocation', async () => {
    const reason = 'Finance team enrollment';
    const email = 'case@example.test';
    const password = 'a long test passphrase';
    const input = { name: 'Case', email, role: 'auditor', reason };
    expect((await request('POST', '/users', accountantToken, input)).statusCode).toBe(403);
    expect((await request('GET', '/users', auditorToken)).statusCode).toBe(403);
    const created = await request('POST', '/users', adminToken, input);
    expect(created.statusCode).toBe(201);
    const { id, activationCode } = created.json();
    const change = { reason, role: 'accountant', enabled: true };
    expect((await request('PATCH', `/users/${seedIds.admin}`, adminToken, change)).statusCode).toBe(403);
    expect((await request('PATCH', `/users/${id}`, otherTenantToken, change)).statusCode).toBe(404);
    expect((await request('GET', '/users', otherTenantToken)).body).not.toContain(email);
    const enrollment = { email, password, code: activationCode };
    const first = await request('POST', '/auth/activate', '', enrollment);
    expect(first.statusCode).toBe(201);
    expect((await request('POST', '/auth/activate', '', enrollment)).statusCode).toBe(401);
    const initial = first.json().accessToken;
    expect((await request('GET', '/audit-events', initial)).statusCode).toBe(200);
    expect((await request('PATCH', `/users/${id}`, adminToken, change)).statusCode).toBe(200);
    expect((await request('GET', '/accounts', initial)).statusCode).toBe(401);
    const login = () => request('POST', '/auth/login', '', { email, password });
    const second = (await login()).json();
    expect(second.role).toBe('accountant');
    expect((await request('GET', '/audit-events', second.accessToken)).statusCode).toBe(403);
    expect((await request('POST', '/auth/logout', second.accessToken)).statusCode).toBe(204);
    expect((await request('GET', '/accounts', second.accessToken)).statusCode).toBe(401);
    const third = (await login()).json();
    expect(
      (await request('PATCH', `/users/${id}`, adminToken, { ...change, enabled: false })).statusCode,
    ).toBe(200);
    expect((await login()).statusCode).toBe(401);
    expect((await request('GET', '/accounts', third.accessToken)).statusCode).toBe(401);
    await request('PATCH', `/users/${id}`, adminToken, change);
    const reset = (await request('POST', `/users/${id}/reset`, adminToken, { reason })).json();
    expect((await login()).statusCode).toBe(401);
    const resetSession = (
      await request('POST', '/auth/activate', '', { ...enrollment, code: reset.activationCode })
    ).json();
    const changed = await request('POST', '/auth/password', resetSession.accessToken, {
      current: password,
      password: 'changed password test',
    });
    expect(changed.statusCode).toBe(201);
    expect((await request('GET', '/accounts', resetSession.accessToken)).statusCode).toBe(401);
    const audit = (await request('GET', '/audit-events?limit=200', adminToken)).body;
    expect(audit).toContain('identity.member.reset');
    expect(audit).toContain('auth.failed');
    for (const secret of [password, activationCode, reset.activationCode, initial])
      expect(audit).not.toContain(secret);
    expect((await getIntegrity(adminToken)).valid).toBe(true);
  });

  it('rolls back user creation when the security audit write fails', async () => {
    await migrationPool.query(`ALTER TABLE audit.audit_events ADD CONSTRAINT simulate_audit_failure
      CHECK (action <> 'identity.member.create') NOT VALID`);
    try {
      const result = await request('POST', '/users', adminToken, {
        name: 'Rollback',
        email: 'rollback@example.test',
        role: 'accountant',
        reason: 'Atomicity test',
      });
      expect(result.statusCode).toBe(500);
      expect((await request('GET', '/users', adminToken)).body).not.toContain('rollback@example.test');
    } finally {
      await migrationPool.query('ALTER TABLE audit.audit_events DROP CONSTRAINT simulate_audit_failure');
    }
  });

  it('uses provider discovery, PKCE, single-use state, nonce, signed ID tokens and local role mapping', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const json = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    let issuer = '';
    let nonce = '';
    let challenge = '';
    let pkceVerified = false;
    const provider = createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/.well-known/openid-configuration') {
        res.end(
          JSON.stringify({
            issuer,
            authorization_endpoint: issuer + '/authorize',
            token_endpoint: issuer + '/token',
            jwks_uri: issuer + '/keys',
            id_token_signing_alg_values_supported: ['RS256'],
          }),
        );
      } else if (req.url === '/keys') {
        res.end(
          JSON.stringify({
            keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', use: 'sig', alg: 'RS256' }],
          }),
        );
      } else if (req.url === '/token') {
        let body = '';
        for await (const part of req) body += part;
        const data = new URLSearchParams(body);
        pkceVerified =
          createHash('sha256')
            .update(data.get('code_verifier') ?? '')
            .digest('base64url') === challenge;
        const now = Math.floor(Date.now() / 1000);
        const content =
          json({ alg: 'RS256', kid: 'test' }) +
          '.' +
          json({
            iss: issuer,
            aud: 'erp',
            sub: 'external-1',
            nonce,
            iat: now,
            exp: now + 120,
            role: 'tenant_admin',
          });
        const signature = sign('sha256', Buffer.from(content), privateKey);
        if (data.get('code') === 'invalid') signature[0] = signature[0]! ^ 1;
        res.end(
          JSON.stringify({
            id_token: content + '.' + signature.toString('base64url'),
            access_token: 'test',
            token_type: 'Bearer',
          }),
        );
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const address = provider.address();
    if (!address || typeof address === 'string') throw new Error('Missing test issuer');
    issuer = `http://127.0.0.1:${address.port}`;
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('OIDC_ISSUER', issuer);
    vi.stubEnv('OIDC_CLIENT_ID', 'erp');
    vi.stubEnv('OIDC_REDIRECT_URI', 'http://127.0.0.1:5173/');
    try {
      const user = await request('POST', '/users', adminToken, {
        email: 'sso@example.test',
        name: 'SSO',
        role: 'auditor',
        ssoSubject: 'external-1',
        reason: 'SSO enrollment',
      });
      expect(user.statusCode).toBe(201);
      expect(user.json().activationCode).toBeNull();
      vi.stubEnv('AUTH_MODE', 'desktop');
      expect(
        (await request('POST', '/auth/dev-token', '', { email: 'dev-admin@example.test' })).statusCode,
      ).toBe(404);
      const begin = async () => {
        const start = await request('POST', '/auth/sso/start', '');
        expect(start.statusCode).toBe(201);
        const { url, state, binding } = start.json();
        const params = new URL(url).searchParams;
        nonce = params.get('nonce')!;
        challenge = params.get('code_challenge')!;
        return { state, binding, code: 'valid' };
      };
      const callback = (data: object) => request('POST', '/auth/sso/callback', '', data);
      const first = await begin();
      expect((await callback({ ...first, binding: 'wrong' })).statusCode).toBe(401);
      nonce = 'wrong';
      expect((await callback(first)).statusCode).toBe(401);
      expect((await callback({ ...(await begin()), code: 'invalid' })).statusCode).toBe(401);
      const valid = await begin();
      const response = await callback(valid);
      expect(response.statusCode).toBe(201);
      expect(pkceVerified).toBe(true);
      expect(response.json().role).toBe('auditor');
      expect((await callback(valid)).statusCode).toBe(401);
      expect((await request('GET', '/users', response.json().accessToken)).statusCode).toBe(403);
    } finally {
      provider.close();
      vi.unstubAllEnvs();
    }
  });
});

function request(method: 'GET' | 'POST' | 'PATCH', path: string, token: string, payload?: object) {
  return server.inject({
    method,
    url: `/api/v1${path}`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(payload ? { payload } : {}),
  });
}

async function periodAction(token: string, periodId: string, action: 'close' | 'reopen', reason: string) {
  return server.inject({
    method: 'POST',
    url: `/api/v1/periods/${periodId}/${action}`,
    headers: { authorization: `Bearer ${token}` },
    payload: { reason },
  });
}

async function createCheckpoint(token: string, reason: string) {
  return server.inject({
    method: 'POST',
    url: '/api/v1/audit/checkpoints',
    headers: { authorization: `Bearer ${token}` },
    payload: { reason },
  });
}

async function getIntegrity(token: string): Promise<AuditIntegrity> {
  const response = await server.inject({
    method: 'GET',
    url: '/api/v1/audit/integrity',
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.statusCode).toBe(200);
  return JSON.parse(response.body) as AuditIntegrity;
}
