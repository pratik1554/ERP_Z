import { existsSync } from 'node:fs';
import { test, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyOffline } from '../src/backup.js';

test('offline copies reject running databases, overwrite and corruption', async () => {
  const root = await mkdtemp(join(tmpdir(), 'erp-backup-'));
  try {
    const source = join(root, 'source'),
      data = join(source, 'postgres'),
      backup = join(root, 'copy');
    await mkdir(source);
    const target = join(root, 'restored');
    await mkdir(data);
    await writeFile(join(source, 'installation.key'), Buffer.alloc(32));
    await writeFile(join(data, 'PG_VERSION'), '18');
    await writeFile(join(data, 'postmaster.pid'), '1');
    await expect(copyOffline(source, backup)).rejects.toThrow('Stop ERP');
    await rm(join(data, 'postmaster.pid'));
    await copyOffline(source, backup);
    {
      await copyOffline(backup, target, true);
      expect(await readFile(join(target, 'postgres', 'PG_VERSION'), 'utf8')).toBe('18');
      await expect(copyOffline(backup, target, true)).rejects.toThrow('EEXIST');
      await writeFile(join(backup, 'postgres', 'extra'), 'changed');
      await expect(copyOffline(backup, target, true)).rejects.toThrow('checksum');
    }
  } finally {
    await rm(root, { recursive: true });
  }
});

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import EmbeddedPostgres from 'embedded-postgres';
import { createMigrationPool, runMigrations, seedDatabase } from '@erp/db';

test.skipIf(process.platform !== 'win32')(
  'boot a restored disposable desktop database',
  async () => {
    const parent = join(process.env.LOCALAPPDATA ?? tmpdir(), 'Temp', 'opencode');
    await mkdir(parent, { recursive: true });
    const root = await mkdtemp(join(parent, 'erp-drill-'));
    const original = join(root, 'source'),
      backup = join(root, 'backup'),
      restore = join(root, 'restore');
    const listener = createServer();
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const address = listener.address();
    listener.close();
    if (!address || typeof address === 'string') throw Error('No free port');
    const port = address.port;
    const { pg_ctl } = createRequire(import.meta.resolve('embedded-postgres'))(
      '@embedded-postgres/windows-x64',
    );
    const secret = randomBytes(32);
    const password = secret.toString('hex');
    const connect = 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/postgres';
    async function check(home: string, seed: boolean) {
      const run = (...args: string[]) =>
        execFileSync(pg_ctl, ['-D', join(home, 'postgres'), '-w', ...args], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 30000,
        });
      run('start', '-l', join(root, 'pg.log'), '-o', '-h 127.0.0.1 -p ' + port);
      try {
        if (seed) await runMigrations(connect);
        const pool = createMigrationPool(connect);
        try {
          if (seed) await seedDatabase(pool);
          return (await pool.query('SELECT id,name FROM platform.tenants ORDER BY id')).rows;
        } finally {
          await pool.end();
        }
      } finally {
        run('stop', '-m', 'fast');
      }
    }
    try {
      await mkdir(original);
      await writeFile(join(original, 'installation.key'), secret);
      const db = new EmbeddedPostgres({
        databaseDir: join(original, 'postgres'),
        user: 'postgres',
        password,
        port,
        authMethod: 'scram-sha-256',
        persistent: true,
        initdbFlags: ['--encoding=UTF8'],
        onLog: () => {},
      });
      await db.initialise();
      const tenants = await check(original, true);
      expect(tenants.length).toBeGreaterThan(0);
      await copyOffline(original, backup);
      await copyOffline(backup, restore, true);
      expect(await readFile(join(restore, 'installation.key'))).toEqual(secret);
      expect(await check(restore, false)).toEqual(tenants);
    } finally {
      if (![original, restore].some((h) => existsSync(join(h, 'postgres', 'postmaster.pid'))))
        await rm(root, { recursive: true, maxRetries: 6, retryDelay: 300 });
    }
  },
  120000,
);
