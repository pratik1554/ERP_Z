import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '@erp/testing';
import { createMigrationPool, runMigrations } from '@erp/db';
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
  it('rolls the schema down and back up', async () => {
    await runMigrations(database.migrationUrl, 'down', Number.POSITIVE_INFINITY);
    const dropped = await pool.query("SELECT to_regclass('finance.journal_entries') AS table_name");
    expect(dropped.rows[0]?.table_name).toBeNull();

    await runMigrations(database.migrationUrl, 'up');
    const restored = await pool.query("SELECT to_regclass('finance.journal_entries') AS table_name");
    expect(restored.rows[0]?.table_name).toBe('finance.journal_entries');
    const checkpointTable = await pool.query("SELECT to_regclass('audit.checkpoints') AS table_name");
    expect(checkpointTable.rows[0]?.table_name).toBe('audit.checkpoints');
  });
});
