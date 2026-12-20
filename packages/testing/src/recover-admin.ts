import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { createMigrationPool, seedIds, withTransaction } from '@erp/db';

const email = 'dev-admin@example.test';

// This is a local maintenance command only. Never expose it through the HTTP API.
function desktopOwner(home: string): string {
  const check = `
    $ErrorActionPreference = 'Stop'
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $root = Join-Path ([Environment]::GetFolderPath('UserProfile')) 'AppData\\Local\\ERP-Financial-Control'
    if ($root -ne $env:ERP_RECOVERY_HOME) { throw 'Not the current Windows profile' }
    foreach ($file in @($root, (Join-Path $root 'installation.key'))) {
      if ((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked path' }
      $acl = (Get-Item -LiteralPath $file).GetAccessControl()
      if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $me -or
          $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]).Count -eq 0) { throw 'Owner mismatch' }
      foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($me,'S-1-5-18','S-1-5-32-544')) {
          throw 'Shared installation'
        }
      }
    }
    $me
  `;
  const sid = execFileSync('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', check],
    { env: { ...process.env, ERP_RECOVERY_HOME: home }, windowsHide: true, encoding: 'utf8', timeout: 15000 }).trim();
  if (!/^S-1-5-21-(\d+-){3}\d+$/.test(sid)) throw Error('Local owner not verified');
  return sid;
}

// Requires a privileged local maintenance connection. No new application grants.
export async function issueRecovery(pool: Pool, owner: string, deliver: (code: string, until: Date) => void) {
  const { tenantA: tenant, admin } = seedIds;
  return withTransaction(pool, async client => {
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
    await client.query('SELECT id FROM platform.tenants WHERE id=$1 FOR UPDATE', [tenant]);
    const target = await client.query(
      `SELECT 1 FROM platform.tenant_memberships m JOIN platform.users u ON u.id=m.user_id
       WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.email=$3 AND u.auth_subject='dev-admin'
         AND m.enabled AND m.role='tenant_admin' AND m.password_hash IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM platform.tenant_memberships a WHERE
           a.tenant_id=m.tenant_id AND a.user_id<>m.user_id AND a.enabled AND a.role='tenant_admin')
       FOR UPDATE OF m,u`, [tenant, admin, email]);
    if (target.rowCount !== 1) throw Error('Recovery requires the sole enabled desktop administrator');
    const code = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(code).digest('hex');
    const result = await client.query<{ setup_until: Date }>(
      `UPDATE platform.tenant_memberships SET setup_hash=$3,
       setup_until=clock_timestamp()+interval '30 minutes'
       WHERE tenant_id=$1 AND user_id=$2 RETURNING setup_until`, [tenant, admin, hash]);
    const until = result.rows[0]!.setup_until;
    await client.query(
      `SELECT audit.append_event(uuidv7(),$1,$2,'auth.desktop_recovery','user',$3,
        NULL,jsonb_build_object('expires', $4::text, 'windowsOwner', $5::text),
        'Windows installation owner requested recovery',uuidv7(),uuidv7())`,
      [tenant, admin, admin, until.toISOString(), owner]);
    deliver(code, until);
    return until;
  });
}

async function main() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || process.argv[2] !== '--issue') {
    throw Error('Use the Windows desktop command with --issue');
  }
  const home = join(process.env.LOCALAPPDATA, 'ERP-Financial-Control');
  const owner = desktopOwner(home);
  const key = readFileSync(join(home, 'installation.key'));
  if (key.length !== 32) throw Error('Invalid installation key');
  const password = createHmac('sha256', key).update('postgres').digest('hex');
  const pool = createMigrationPool('postgresql://postgres:' + password + '@127.0.0.1:55432/erp');
  try {
    const db = await pool.query('SHOW data_directory');
    if (realpathSync(db.rows[0].data_directory) !== realpathSync(join(home, 'postgres'))) {
      throw Error('Unexpected PostgreSQL installation');
    }
    const file = join(home, 'recovery-' + randomUUID().slice(0, 8) + '.txt');
    const expiry = await issueRecovery(pool, owner, (code, until) => {
      writeFileSync(file, [email, 'Expires ' + until.toString(), 'Single-use code', code,
        'Delete this file after use.'].join('\r\n'), { flag: 'wx', mode: 0o600 });
    });
    console.log('Recovery issued for', email, 'until', expiry.toString(), 'in', file);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Could not issue desktop recovery. Check ownership, account eligibility and the local database.'); process.exitCode = 1; });
}
