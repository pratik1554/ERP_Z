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
} from '@erp/db';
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

const url = '/api/v1/treasury';
let seq = 0;
function send(command: Record<string, unknown>, key = 'bank-' + ++seq, token = accountantToken) {
  return post(url, token, { command }, key);
}
async function ok(command: Record<string, unknown>, key?: string, token?: string) {
  const result = await send(command, key, token);
  expect(result.statusCode, result.body).toBe(201);
  return result.json();
}
async function read(accountId?: string, statementId?: string) {
  const result = await get(
    url + (accountId ? '?accountId=' + accountId + (statementId ? '&statementId=' + statementId : '') : ''),
    auditorToken,
  );
  expect(result.statusCode, result.body).toBe(200);
  return result.json();
}
const cash = seedIds.cashA;
const date = '2026-12-10';
const create = (code: string) =>
  ok({ kind: 'account', code, name: 'Test bank ' + code }, undefined, adminToken);
const transfer = (toAccountId: string, reference: string, amount = '100') => ({
  kind: 'transfer',
  accountId: cash,
  toAccountId,
  date,
  amount,
  reference,
});
const statement = (accountId: string, closing: string, rows: unknown[]) => ({
  kind: 'import',
  accountId,
  opening: '0',
  closing,
  from: '2026-12-01',
  to: '2026-12-20',
  rows,
});

describe('Banking and treasury', () => {
  it('restricts setup and prevents cross-tenant access and duplicate accounts', async () => {
    const setup = { kind: 'account', code: '1020', name: 'Reserve' };
    expect((await send(setup)).statusCode).toBe(403);
    expect((await send(setup, undefined, auditorToken)).statusCode).toBe(403);
    const { accountId } = await ok(setup, undefined, adminToken);
    expect((await send(setup, undefined, adminToken)).statusCode).toBe(409);
    expect((await get(url + '?accountId=' + accountId, otherTenantToken)).statusCode).toBe(404);
    expect((await send(transfer(seedIds.cashB, 'wrong tenant'))).statusCode).toBe(422);
    expect((await send(transfer(seedIds.inventoryA, 'inventory'))).statusCode).toBe(422);
    expect((await post(url, adminToken, { command: setup })).statusCode).toBe(400);
    await expect(
      withTenantTransaction(appPool, seedIds.tenantA, (c) => c.query('DELETE FROM treasury.items')),
    ).rejects.toThrow();
  });

  it('posts transfers exactly once and rolls back on closed dates', async () => {
    const { accountId } = await create('1021');
    const tx = transfer(accountId, 'TR01');
    const results = await Promise.all([ok(tx, 'same'), ok(tx, 'same')]);
    expect(results.map((r) => r.idempotentReplay).sort()).toEqual([false, true]);
    expect((await send({ ...tx, amount: '200' }, 'same')).statusCode).toBe(409);
    expect((await send(tx)).statusCode).toBe(409);
    expect((await send({ ...tx, date: '2000-01-01', reference: 'old' })).statusCode).toBe(422);
    const data = await read(accountId);
    expect(data.count).toBe(1);
    expect(data.ledger[0].amount).toBe('100.000000');
    expect((await read(cash)).ledger[0].amount).toBe('-100.000000');
  });

  it('balances the statement, posts charges and interest, snapshots and carries outstanding lines', async () => {
    const { accountId } = await create('1022');
    await ok(transfer(accountId, 'TR02'));
    await ok(transfer(accountId, 'unpresented', '20'));
    const rows = [
      { date, reference: 'TR02', amount: '100' },
      { date, reference: 'fee', amount: '-3' },
      { date, reference: 'interest', amount: '2' },
    ];
    expect((await send(statement(accountId, '100', rows))).statusCode).toBe(422);
    const { statementId, autoMatched } = await ok(statement(accountId, '99', rows));
    expect(autoMatched).toBe(1);
    const scope = { accountId, statementId };
    expect((await send({ kind: 'finalize', ...scope })).statusCode).toBe(409);
    const before = (await read(accountId)).report;
    const fee = { ...scope, kind: 'fee', itemId: before.rows[1].id };
    expect((await send({ ...fee, kind: 'interest' })).statusCode).toBe(422);
    const attempts = await Promise.all([send(fee), send(fee)]);
    expect(attempts.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    await ok({ ...scope, kind: 'interest', itemId: before.rows[2].id });
    const after = (await read(accountId)).report;
    expect(after).toMatchObject({
      difference: '0.000000',
      bookBalance: '119.000000',
      outstanding: '20.000000',
    });
    expect(after.rows.map((r: { method: string }) => r.method)).toEqual(['auto', 'fee', 'interest']);
    const postings =
      await migrationPool.query(`SELECT a.code,(l.debit-l.credit)::text value FROM treasury.postings p
      JOIN finance.journal_lines l ON l.entry_id=p.entry_id JOIN finance.accounts a ON a.id=l.account_id
      WHERE a.code IN ('4100','5300') ORDER BY a.code`);
    expect(postings.rows).toEqual([
      { code: '4100', value: '-2.000000' },
      { code: '5300', value: '3.000000' },
    ]);
    await ok({ ...scope, kind: 'finalize' });
    expect((await send({ ...scope, kind: 'unmatch', itemId: before.rows[0].id })).statusCode).toBe(409);
    expect((await send(statement(accountId, '99', rows))).statusCode).toBe(409);
    const next = await ok({
      ...statement(accountId, '119', [{ date: '2026-12-21', reference: 'cleared', amount: '20' }]),
      from: '2026-12-21',
      to: '2026-12-31',
      opening: '99',
    });
    const current = (await read(accountId)).report;
    await ok({
      kind: 'match',
      accountId,
      statementId: next.statementId,
      itemId: current.rows[0].id,
      lineId: current.openLines[0].id,
    });
    expect((await read(accountId, statementId)).report).toEqual(after);
    expect((await read(accountId)).report.openLines).toHaveLength(0);
    const audit = await migrationPool.query(
      "SELECT count(*) FROM audit.audit_events WHERE action='treasury.fee'",
    );
    expect(audit.rows[0].count).toBe('1');
  });

  it('requires manual choice for ambiguous amounts and permits undo and draft discard', async () => {
    const { accountId } = await create('1023');
    await ok(transfer(accountId, 'TR03'));
    const row = { date, amount: '100', reference: 'TR03' };
    const { statementId, autoMatched } = await ok(statement(accountId, '200', [row, row]));
    expect(autoMatched).toBe(0);
    const report = (await read(accountId)).report;
    const match = {
      accountId,
      statementId,
      kind: 'match',
      itemId: report.rows[0].id,
      lineId: report.openLines[0].id,
    };
    await ok(match);
    expect((await send({ ...match, itemId: report.rows[1].id })).statusCode).toBe(409);
    await ok({ kind: 'unmatch', accountId, statementId, itemId: match.itemId });
    await ok({ kind: 'discard', accountId, statementId });
    expect((await read(accountId)).report).toBeNull();
  });

  it('rolls back both the journal and idempotency key if treasury audit fails', async () => {
    const { accountId } = await create('1024');
    const operation = transfer(accountId, 'rollback-test');
    await migrationPool.query(
      "ALTER TABLE audit.audit_events ADD CONSTRAINT reject_transfer CHECK(action <> 'treasury.transfer') NOT VALID",
    );
    try {
      expect((await send(operation, 'failed-transfer')).statusCode).toBe(500);
      expect((await read(accountId)).count).toBe(0);
      expect(
        (
          await migrationPool.query(
            "SELECT 1 FROM platform.idempotency_records WHERE idempotency_key='failed-transfer'",
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await migrationPool.query('ALTER TABLE audit.audit_events DROP CONSTRAINT reject_transfer');
    }
    expect((await ok(operation, 'failed-transfer')).idempotentReplay).toBe(false);
    expect((await read(accountId)).count).toBe(1);
  });

  it('honors opening balances, validates dates and rejects mismatched references and wrong signed amounts', async () => {
    const { accountId } = await create('1025');
    await ok(transfer(accountId, 'prior'));
    await ok({ ...transfer(accountId, 'cheque'), date: '2026-12-12' });
    const input = {
      ...statement(accountId, '200', [{ date: '2026-12-12', reference: 'other', amount: '100' }]),
      from: '2026-12-11',
    };
    expect((await send(input)).statusCode).toBe(409);
    expect(
      (await send({ ...input, opening: '100', rows: [{ date, reference: 'outside', amount: '100' }] }))
        .statusCode,
    ).toBe(422);
    const { statementId, autoMatched } = await ok({ ...input, opening: '100' });
    expect(autoMatched).toBe(0);
    const { report } = await read(accountId);
    expect(report.openLines).toHaveLength(1);
    expect(report.openLines[0].reference).toBe('cheque');
    const wrong = (await ok(transfer(accountId, 'wrong', '50'))).journalId;
    const line = await migrationPool.query(
      'SELECT id FROM finance.journal_lines WHERE entry_id=$1 AND account_id=$2',
      [wrong, accountId],
    );
    expect(
      (
        await send({
          kind: 'match',
          accountId,
          statementId,
          itemId: report.rows[0].id,
          lineId: line.rows[0].id,
        })
      ).statusCode,
    ).toBe(409);
  });
});
