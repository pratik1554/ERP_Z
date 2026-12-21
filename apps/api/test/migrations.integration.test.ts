import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '@erp/testing';
import { createMigrationPool, runMigrations, seedIds, withTransaction } from '@erp/db';
import type { Pool } from 'pg';

let database: TestDatabase;
let pool: Pool;

beforeAll(async () => {
  database = await startTestDatabase();
  pool = createMigrationPool(database.migrationUrl);
});

afterAll(async () => {
  await pool.end();
  await database.stop();
});

describe('migrations', () => {
  it('upgrades existing stock without inventing costs and opens it once with an audited journal', async () => {
    const versions = await pool.query("SELECT count(*)::int AS count FROM pgmigrations WHERE name >= '009_'");
    await runMigrations(database.migrationUrl, 'down', versions.rows[0].count);
    await pool.query(
      'INSERT INTO inventory.stock_balances (tenant_id,item_id,warehouse_id,quantity) VALUES ($1,$2,$3,3)',
      [seedIds.tenantA, seedIds.itemA1, seedIds.warehouseMainA],
    );
    await runMigrations(database.migrationUrl);
    const pending = await pool.query('SELECT stock_value FROM inventory.stock_balances');
    expect(pending.rows).toEqual([{ stock_value: null }]);
    const open = () => withTransaction(pool, async (client) => {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [seedIds.tenantA]);
      return client.query(
        "SELECT inventory.open_balance($1,$2,$3,$4,'2026-12-01',12.50) AS journal",
        [seedIds.tenantA, seedIds.admin, seedIds.itemA1, seedIds.warehouseMainA],
      );
    });
    const opened = await open();
    await expect(open()).rejects.toThrow('NO_PENDING_OPENING');
    const journal = await pool.query(
      'SELECT account_id, debit::text, credit::text FROM finance.journal_lines WHERE entry_id = $1 ORDER BY debit DESC',
      [opened.rows[0].journal],
    );
    expect(journal.rows).toEqual([
      { account_id: seedIds.inventoryA, debit: '12.500000', credit: '0.000000' },
      { account_id: seedIds.equityA, debit: '0.000000', credit: '12.500000' },
    ]);
    expect((await pool.query("SELECT 1 FROM audit.audit_events WHERE action = 'inventory.balance.opened'")).rowCount).toBe(1);
    expect((await pool.query("SELECT 1 FROM events.outbox WHERE event_type = 'inventory.balance.opened'")).rowCount).toBe(1);
  });

  it('rolls the schema down and back up', async () => {
    await runMigrations(database.migrationUrl, 'down', Number.POSITIVE_INFINITY);
    const dropped = await pool.query("SELECT to_regclass('finance.journal_entries') AS table_name");
    expect(dropped.rows[0]?.table_name).toBeNull();

    await runMigrations(database.migrationUrl, 'up');
    const restored = await pool.query("SELECT to_regclass('finance.journal_entries') AS table_name");
    expect(restored.rows[0]?.table_name).toBe('finance.journal_entries');
    const checkpointTable = await pool.query("SELECT to_regclass('audit.checkpoints') AS table_name");
    expect(checkpointTable.rows[0]?.table_name).toBe('audit.checkpoints');
    const inventoryTable = await pool.query("SELECT to_regclass('inventory.stock_entries') AS table_name");
    expect(inventoryTable.rows[0]?.table_name).toBe('inventory.stock_entries');
    const procurementTable = await pool.query("SELECT to_regclass('procurement.purchase_orders') AS table_name");
    expect(procurementTable.rows[0]?.table_name).toBe('procurement.purchase_orders');
    const salesTable = await pool.query("SELECT to_regclass('sales.sales_orders') AS table_name");
    expect(salesTable.rows[0]?.table_name).toBe('sales.sales_orders');
    const invoiceTable = await pool.query("SELECT to_regclass('sales.invoices') AS table_name");
    expect(invoiceTable.rows[0]?.table_name).toBe('sales.invoices');
    const ap = await pool.query("SELECT to_regclass('procurement.supplier_payments') AS table_name");
    expect(ap.rows[0]?.table_name).toBe('procurement.supplier_payments');
    const returns = await pool.query("SELECT to_regclass('adjustments.documents') AS table_name");
    expect(returns.rows[0]?.table_name).toBe('adjustments.documents');
    const taxes = await pool.query("SELECT to_regclass('taxes.tax_ledger') AS ledger");
    expect(taxes.rows[0]?.ledger).toBe('taxes.tax_ledger');
    const banking = await pool.query("SELECT to_regclass('treasury.statements') AS statements");
    expect(banking.rows[0]?.statements).toBe('treasury.statements');
    const hrms = await pool.query("SELECT to_regclass('hrms.employees') AS employees");
    expect(hrms.rows[0]?.employees).toBe('hrms.employees');
    const manufacturing = await pool.query("SELECT to_regclass('manufacturing.production_orders') AS orders");
    expect(manufacturing.rows[0]?.orders).toBe('manufacturing.production_orders');
    const auditTrigger = await pool.query(
      "SELECT tgname FROM pg_trigger WHERE tgrelid = 'audit.audit_events'::regclass AND tgname = 'audit_events_append_only'",
    );
    expect(auditTrigger.rows[0]?.tgname).toBe('audit_events_append_only');
  });
});
