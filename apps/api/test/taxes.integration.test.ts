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

const rates = '/api/v1/taxes/rates';
const report = '/api/v1/taxes/report?from=2026-12-01&to=2026-12-31';
const day = '2026-12-10';
const setup = {
  code: 'TEST',
  name: 'Example rate',
  taxCodeId: null,
  rate: '10',
  effectiveFrom: day,
  effectiveTo: null,
  supersede: false,
};
let taxCodeId: string;
let receiptId: string;
let shipmentId: string;
let saleId: string;
let purchaseId: string;

async function create(url: string, body: Record<string, unknown>, key: string, token = accountantToken) {
  const response = await post(url, token, body, key);
  expect(response.statusCode, response.body).toBe(201);
  return JSON.parse(response.body);
}
async function totals() {
  const res = await get(report, auditorToken);
  expect(res.statusCode, res.body).toBe(200);
  return JSON.parse(res.body);
}
async function source(purchase: boolean, key: string, service = false, mixed = false) {
  const base = purchase ? '/api/v1/procurement/purchase-orders' : '/api/v1/sales/sales-orders';
  const quantity = purchase ? '4' : '3';
  const order = await create(
    base,
    {
      ...(purchase ? { supplierId: seedIds.supplierA1 } : { customerId: seedIds.customerA1 }),
      currency: 'INR',
      businessDate: '2026-12-01',
      expectedDate: null,
      description: 'Tax fixture',
      lines: [
        {
          itemId: service ? null : seedIds.itemA1,
          description: 'Test line',
          quantity,
          unitPrice: purchase ? '10' : '20',
        },
        ...(mixed ? [{itemId:null,description:'Second line',quantity:'1',unitPrice:'100'}] : []),
      ],
    },
    key + '-order',
  );
  const path = base + '/' + order.order.id;
  expect((await post(path + '/approve', accountantToken)).statusCode).toBe(200);
  const posted = await create(
    path + (purchase ? '/receipts' : '/shipments'),
    {
      businessDate: '2026-12-02',
      notes: null,
      lines: [
        {
          orderLineId: order.order.lines[0].id,
          quantity,
          warehouseId: service ? null : seedIds.warehouseMainA,
        },
        ...(mixed ? [{orderLineId:order.order.lines[1].id,quantity:"1",warehouseId:null}] : []),
      ],
    },
    key + '-source',
  );
  return purchase ? posted.receipt : posted.shipment;
}

describe('Tax management', () => {
  it('restricts setup to admins, prevents duplicate rates, audits changes and isolates tenants', async () => {
    expect((await post(rates, accountantToken, setup, 'denied')).statusCode).toBe(403);
    expect((await post(rates, adminToken, { ...setup, rate: 10 }, 'numeric')).statusCode).toBe(400);
    expect((await post(rates, adminToken, { ...setup, rate: '100.0001' }, 'range')).statusCode).toBe(400);
    const first = await create(rates, setup, 'setup', adminToken);
    taxCodeId = first.taxCodeId;
    expect(first.rate).toBe('10.0000');
    expect((await create(rates, setup, 'setup', adminToken)).idempotentReplay).toBe(true);
    expect((await post(rates, adminToken, { ...setup, rate: '8' }, 'setup')).statusCode).toBe(409);
    const overlap = await post(
      rates,
      adminToken,
      { ...setup, taxCodeId, code: null, name: null, effectiveFrom: '2026-12-11' },
      'overlap',
    );
    expect(JSON.parse(overlap.body).code).toBe('TAX_RATE_OVERLAP');
    expect(JSON.parse((await get(rates, otherTenantToken)).body)).toEqual([]);
    expect(
      (await migrationPool.query("SELECT 1 FROM audit.audit_events WHERE action='taxes.rate.scheduled'"))
        .rowCount,
    ).toBe(1);
    expect(
      (await migrationPool.query("SELECT 1 FROM events.outbox WHERE event_type='taxes.rate.scheduled'"))
        .rowCount,
    ).toBe(1);
    await withTenantTransaction(appPool, seedIds.tenantA, async (client) => {
      await expect(client.query('UPDATE taxes.tax_rates SET rate=90')).rejects.toMatchObject({
        code: '42501',
      });
    });
  });

  it('charges recoverable input tax separately from inventory and rejects missing rates', async () => {
    const receipt = await source(true, 'purchase');
    receiptId = receipt.id;
    const url = '/api/v1/procurement/invoices';
    const body = { receiptId, supplierReference: 'BUY-1', businessDate: day, dueDate: null, taxCodeId, gst: {supplier:'27',place:'27'} };
    expect(
      JSON.parse((await post(url, accountantToken, { ...body, businessDate: '2026-12-09' }, 'early')).body)
        .code,
    ).toBe('TAX_RATE_MISSING');
    expect(
      JSON.parse((await post(url, accountantToken, { ...body, taxCodeId: seedIds.itemB1 }, 'foreign')).body)
        .code,
    ).toBe('INVALID_TAX_CODE');
    const { invoice } = await create(url, body, 'buy');
    purchaseId = invoice.id;
    expect(invoice).toMatchObject({
      subtotalAmount: '40.000000',
      taxAmount: '4.000000',
      totalAmount: '44.000000',
      amountOutstanding: '44.000000',
    });
    expect(invoice.lines[0].taxAmount).toBe('4.000000');
    expect(JSON.parse((await get(url+'?outstanding=yes&search=buy-1',auditorToken)).body)).toMatchObject([{id:invoice.id}]);
    expect(JSON.parse((await get(url+'?search=unmatched',auditorToken)).body)).toEqual([]);
    expect((await totals()).entries[0]).toMatchObject({cgst:'2.000000',sgst:'2.000000',igst:'0'});
    const amounts = await migrationPool.query(
      `SELECT a.code,(l.debit-l.credit)::text net FROM finance.journal_lines l
      JOIN finance.accounts a ON a.id=l.account_id WHERE l.entry_id=$1 ORDER BY a.code`,
      [invoice.journalEntryId],
    );
    expect(amounts.rows.map((r) => [r.code, r.net])).toEqual([
      ['1300', '4.000000'],
      ['2000', '-44.000000'],
      ['2100', '40.000000'],
    ]);
    expect((await create(url, body, 'buy')).idempotentReplay).toBe(true);
    expect((await totals()).count).toBe(1);
  });

  it('charges output tax, reconciles both controls and locks already used rates', async () => {
    const shipment = await source(false, 'sale');
    shipmentId = shipment.id;
    const { invoice } = await create(
      '/api/v1/sales/invoices',
      { shipmentId, businessDate: '2026-12-12', dueDate: null, taxCodeId },
      'sell',
    );
    saleId = invoice.id;
    expect(invoice).toMatchObject({
      taxCode: 'TEST',
      taxRate: '10.0000',
      taxAmount: '6.000000',
      totalAmount: '66.000000',
    });
    expect(await totals()).toMatchObject({
      count: 2,
      inputTax: '4.000000',
      outputTax: '6.000000',
      netTax: '2.000000',
      inputLedger: '4.000000',
      outputLedger: '6.000000',
    });
    expect(JSON.parse((await get(report, otherTenantToken)).body).count).toBe(0);
    const next = { ...setup, code: null, name: null, taxCodeId, rate: '15', supersede: true };
    const conflict = await post(rates, adminToken, { ...next, effectiveFrom: '2026-12-11' }, 'past');
    expect(JSON.parse(conflict.body).code).toBe('TAX_RATE_USED');
    await create(rates, { ...next, effectiveFrom: '2026-12-15' }, 'next', adminToken);
    expect(JSON.parse((await get(rates, auditorToken)).body)[1].effectiveTo).toBe('2026-12-14');
    const invalid = await post(
      '/api/v1/sales/customer-receipts',
      accountantToken,
      {
        invoiceId: saleId,
        businessDate: '2026-12-12',
        amount: '1',
        reference: null,
        accountId: '01900000-0000-7000-8000-000000000113',
      },
      'bad-cash',
    );
    expect(JSON.parse(invalid.body).code).toBe('INVALID_ACCOUNT');
  });

  it('uses original line rates after a change on returns and debit notes, including partial rounding', async () => {
    const sale = JSON.parse((await get('/api/v1/sales/invoices/' + saleId, auditorToken)).body);
    const buy = JSON.parse((await get('/api/v1/procurement/invoices/' + purchaseId, auditorToken)).body);
    const url = '/api/v1/adjustments';
    const posted = await create(
      url,
      {
        sourceLineId: sale.lines[0].shipmentLineId,
        invoiceId: sale.id,
        kind: 'sales_return',
        businessDate: '2026-12-16',
        quantity: '1',
        amount: null,
        reason: 'Customer return',
      },
      'return',
    );
    expect(posted.note).toMatchObject({ taxAmount: '2.000000', applied: '22.000000' });
    const debit = {
      sourceLineId: buy.lines[0].receiptLineId,
      invoiceId: buy.id,
      kind: 'supplier_debit',
      businessDate: '2026-12-17',
      quantity: null,
      reason: 'Price correction',
    };
    const a = await create(url, { ...debit, amount: '3.333335' }, 'part1');
    const b = await create(url, { ...debit, amount: '6.666665' }, 'part2');
    expect(a.document.taxAmount).toBe('0.333334');
    expect(b.document.taxAmount).toBe('0.666666');
    expect(await totals()).toMatchObject({
      count: 5,
      inputTax: '3.000000',
      outputTax: '4.000000',
      netTax: '1.000000',
      inputLedger: '3.000000',
      outputLedger: '4.000000',
    });
    expect(
      JSON.parse((await get('/api/v1/procurement/invoices/' + purchaseId, auditorToken)).body)
        .amountOutstanding,
    ).toBe('33.000000');
    expect(
      JSON.parse((await get('/api/v1/sales/invoices/' + saleId, auditorToken)).body).amountOutstanding,
    ).toBe('44.000000');
  });

  it('reverses input and output tax on the cancellation date and protects the tax ledger', async () => {
    for (const purchase of [true, false]) {
      const s = await source(purchase, 'cancel-' + purchase, true);
      const url = purchase ? '/api/v1/procurement/invoices' : '/api/v1/sales/invoices';
      const { invoice } = await create(
        url,
        {
          ...(purchase ? { receiptId: s.id, supplierReference: 'BUY-2' } : { shipmentId: s.id }),
          businessDate: '2026-12-15',
          dueDate: null,
          taxCodeId,
        },
        'inv-' + purchase,
      );
      expect(invoice.taxRate).toBe('15.0000');
      const res = await post(url + '/' + invoice.id + '/cancel', accountantToken, {
        businessDate: '2026-12-20',
        reason: 'Correction required',
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    const result = await totals();
    expect(result).toMatchObject({
      count: 9,
      inputTax: '3.000000',
      outputTax: '4.000000',
      netTax: '1.000000',
    });
    expect(result.entries.filter((r: { reversalOf: string | null }) => r.reversalOf)).toHaveLength(2);
    const dayReport = JSON.parse(
      (await get('/api/v1/taxes/report?from=2026-12-20&to=2026-12-20&limit=1', auditorToken)).body,
    );
    expect(dayReport).toMatchObject({ count: 2, inputTax: '-6.000000', outputTax: '-9.000000' });
    expect(dayReport.entries).toHaveLength(1);
    await expect(migrationPool.query('DELETE FROM taxes.tax_ledger')).rejects.toThrow(
      'TAX_LEDGER_APPEND_ONLY',
    );
    await expect(migrationPool.query('TRUNCATE taxes.tax_ledger')).rejects.toThrow('TAX_LEDGER_APPEND_ONLY');
  });
  it('records a zero-rated invoice separately from untaxed invoices and rejects overlapping schedules', async () => {
    const zero = await create(
      rates,
      { ...setup, code: 'ZERO', rate: '0', effectiveTo: '2026-12-20' },
      'zero-rate',
      adminToken,
    );
    const future = {
      ...setup,
      code: null,
      name: null,
      taxCodeId: zero.taxCodeId,
      effectiveFrom: '2026-12-21',
      rate: '7.125',
    };
    const attempts = await Promise.all(
      ['one', 'two'].map((k) => post(rates, adminToken, future, 'concurrent-' + k)),
    );
    expect(attempts.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const s = await source(false, 'zero-service', true);
    const { invoice } = await create(
      '/api/v1/sales/invoices',
      { shipmentId: s.id, businessDate: '2026-12-20', dueDate: null, taxCodeId: zero.taxCodeId },
      'zero-bill',
    );
    expect(invoice).toMatchObject({
      taxCode: 'ZERO',
      taxRate: '0.0000',
      taxAmount: '0.000000',
      totalAmount: '60.000000',
    });
    const rows = await migrationPool.query(
      'SELECT tax_amount::text FROM taxes.tax_ledger WHERE source_id=$1',
      [invoice.id],
    );
    expect(rows.rows).toEqual([{ tax_amount: '0.000000' }]);
    expect(
      (
        await migrationPool.query('SELECT count(*)::int n FROM finance.journal_lines WHERE entry_id=$1', [
          invoice.journalEntryId,
        ])
      ).rows[0].n,
    ).toBe(2);
  });

  it('rolls back the invoice, journal and request key if tax ledger insertion fails', async () => {
    const r = await source(true, 'atomic', true);
    const payload = {
      receiptId: r.id,
      supplierReference: 'TEST-ROLLBACK',
      businessDate: '2026-12-24',
      taxCodeId,
      dueDate: null,
    };
    const url = '/api/v1/procurement/invoices';
    const count = async () =>
      (await migrationPool.query('SELECT count(*) FROM finance.journal_entries')).rows[0].count;
    const before = await count();
    await migrationPool.query(
      "ALTER TABLE taxes.tax_ledger ADD CONSTRAINT fail_test CHECK(source_label <> 'TEST-ROLLBACK') NOT VALID",
    );
    try {
      const failed = await post(url, accountantToken, payload, 'rollback');
      expect(failed.statusCode).toBe(500);
      expect(await count()).toBe(before);
      expect(
        (
          await migrationPool.query(
            "SELECT 1 FROM platform.idempotency_records WHERE idempotency_key='rollback'",
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await migrationPool.query(
            "SELECT 1 FROM procurement.invoices WHERE supplier_reference='TEST-ROLLBACK'",
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await migrationPool.query('ALTER TABLE taxes.tax_ledger DROP CONSTRAINT fail_test');
    }
    const { invoice } = await create(url, payload, 'rollback');
    expect(invoice).toMatchObject({ taxAmount: '6.000000', totalAmount: '46.000000' });
    const report = await totals();
    expect(report.inputTax).toBe(report.inputLedger);
    expect(report.outputTax).toBe(report.outputLedger);
  });

  it('reconciles supplier payments and customer receipts without duplicating their journals', async () => {
    const { accountId } = await create(
      '/api/v1/treasury',
      { command: { kind: 'account', code: '1081', name: 'Settlements' } },
      'bank-account',
      adminToken,
    );
    const businessDate = '2026-12-19';
    for (const purchase of [true, false]) {
      const key = 'settlement-' + purchase;
      const doc = await source(purchase, key, true);
      const base = purchase ? '/api/v1/procurement' : '/api/v1/sales';
      const { invoice } = await create(
        base + '/invoices',
        {
          businessDate,
          dueDate: null,
          taxCodeId,
          ...(purchase ? { receiptId: doc.id, supplierReference: 'BANK-INVOICE' } : { shipmentId: doc.id }),
        },
        key + '-invoice',
      );
      await create(
        base + (purchase ? '/supplier-payments' : '/customer-receipts'),
        { invoiceId: invoice.id, businessDate, accountId, amount: purchase ? '10' : '22', reference: key },
        key + '-payment',
      );
    }
    const count = async () =>
      (await migrationPool.query('SELECT count(*) FROM finance.journal_entries')).rows[0].count;
    const before = await count();
    const result = await create(
      '/api/v1/treasury',
      {
        command: {
          kind: 'import',
          accountId,
          from: businessDate,
          to: businessDate,
          opening: '0',
          closing: '12',
          rows: [
            { date: businessDate, amount: '-10', reference: 'settlement-true' },
            { date: businessDate, amount: '22', reference: 'settlement-false' },
          ],
        },
      },
      'bank-import',
    );
    expect(result.autoMatched).toBe(2);
    expect(await count()).toBe(before);
  });

  it('groups mixed rates and reverses the original interstate components',async()=>{
    const extra=await create(rates,{...setup,code:'SECOND',rate:'5'},'second-rate',adminToken);
    for(const purchase of [true,false]){
      const key='mixed-'+purchase;
      const doc=await source(purchase,key,true,true);
      const url='/api/v1/'+(purchase?'procurement':'sales')+'/invoices';
      const body={...(purchase?{receiptId:doc.id,supplierReference:key}:{shipmentId:doc.id}),
        businessDate:'2026-12-12', dueDate:null,taxCodeId,gst:{supplier:'27',place:'29'},
        lineTaxes:{[doc.lines[1].id]:extra.taxCodeId}};
      const {invoice}=await create(url,body,key);
      expect(invoice.lines[1].taxAmount).toBe('5.000000');
      expect(invoice.lines[0].taxAmount).toBe(purchase?'4.000000':'6.000000');
      expect(invoice.taxAmount).toBe(purchase?'9.000000':'11.000000');
      const early=await post(url+'/'+invoice.id+'/cancel',accountantToken,{businessDate:'2026-12-11',reason:'Backdated reversal'});
      expect(early.statusCode).toBeGreaterThanOrEqual(400);
      expect(early.statusCode).toBeLessThan(500);
      const cancel=await post(url+'/'+invoice.id+'/cancel',accountantToken,{businessDate:'2026-12-22',reason:'Mixed reversal'});
      expect(cancel.statusCode,cancel.body).toBe(200);
      const items=(await totals()).entries.filter((e:{sourceId:string})=>e.sourceId===invoice.id);
      expect(items).toHaveLength(4);
      for (const item of items) expect(item).toMatchObject({igst:item.taxAmount,cgst:'0',sgst:'0'});
    }
  });
});
