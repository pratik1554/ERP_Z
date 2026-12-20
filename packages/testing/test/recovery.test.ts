import { test, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createMigrationPool, seedIds } from '@erp/db';
import { issueRecovery } from '../src/recover-admin.js';
import { startTestDatabase } from '../src/test-database.js';

test('desktop recovery is scoped, audited, expiring and atomic', async () => {
  const db = await startTestDatabase();
  const pool = createMigrationPool(db.migrationUrl);
  const args = [seedIds.tenantA, seedIds.admin];
  try {
    const issue = (deliver: (code: string) => void) => issueRecovery(pool, 'test-owner', deliver);
    const ignored = () => { throw Error('unexpected delivery'); };
    await expect(issue(ignored)).rejects.toThrow('sole enabled');
    await pool.query("UPDATE platform.tenant_memberships SET password_hash='test' WHERE tenant_id=$1 AND user_id=$2", args);
    await pool.query("UPDATE platform.tenant_memberships SET role='tenant_admin' WHERE user_id=$1", [seedIds.accountant]);
    await expect(issue(ignored)).rejects.toThrow('sole enabled');
    await pool.query("UPDATE platform.tenant_memberships SET role='accountant' WHERE user_id=$1", [seedIds.accountant]);
    await expect(issue(ignored)).rejects.toThrow('unexpected delivery');
    let value = '';
    const expiry = await issue(code => { value = code; });
    // Compare against the database clock that issued the deadline. Windows and Node
    // can report different wall times even within one scheduler tick.
    const deadline = await pool.query(
      `SELECT setup_until, setup_until - clock_timestamp() BETWEEN interval '29 minutes'
        AND interval '30 minutes' AS in_window FROM platform.tenant_memberships
        WHERE tenant_id=$1 AND user_id=$2`, args);
    expect(deadline.rows[0]).toEqual({ setup_until: expiry, in_window: true });
    const records = await pool.query('SELECT user_id,password_hash,setup_hash FROM platform.tenant_memberships WHERE setup_hash IS NOT NULL');
    expect(records.rows).toEqual([{ user_id: seedIds.admin, password_hash: 'test',
      setup_hash: createHash('sha256').update(value).digest('hex') }]);
    const events = await pool.query("SELECT * FROM audit.audit_events WHERE action='auth.desktop_recovery'");
    expect(events.rowCount).toBe(1);
    expect(JSON.stringify(events.rows)).not.toContain(value);
  } finally {
    await pool.end();
    await db.stop();
  }
}, 90000);
