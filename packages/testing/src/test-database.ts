import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import { createMigrationPool, runMigrations, seedDatabase } from '@erp/db';

export interface TestDatabase {
  migrationUrl: string;
  appUrl: string;
  workerUrl: string;
  stop: () => Promise<void>;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Unable to allocate a test port');
  }
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const base = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'Temp', 'opencode')
    : tmpdir();
  await mkdir(base, { recursive: true });
  const databaseDir = await mkdtemp(join(base, 'erp-postgres-'));
  const port = await freePort();
  const embedded = new EmbeddedPostgres({
    databaseDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
    onLog: () => undefined,
    onError: () => undefined,
  });

  // On Windows embedded-postgres stops clusters with `taskkill /f /t`, which
  // can leave PostgreSQL child processes (and inherited pipes) behind. Ask
  // PostgreSQL itself to shut down cleanly instead.
  async function stopDatabase() {
    if (process.platform !== 'win32') {
      await embedded.stop().catch(() => undefined);
      return;
    }
    const requireBinary = createRequire(import.meta.resolve('embedded-postgres'));
    const { pg_ctl } = requireBinary('@embedded-postgres/windows-x64') as { pg_ctl: string };
    for (const mode of ['fast', 'immediate'] as const) {
      const stopped = await new Promise<boolean>((resolve) => {
        execFile(
          pg_ctl,
          ['stop', '-D', databaseDir, '-m', mode, '-w', '-t', '15'],
          { windowsHide: true },
          (error) => resolve(!error),
        );
      });
      if (stopped) break;
    }
    // The server has already shut down; clear the library's process handle so
    // its exit hook does not wait on a process that no longer exists.
    (embedded as unknown as { process?: unknown }).process = undefined;
  }

  try {
    await embedded.initialise();
    await embedded.start();
    await embedded.createDatabase('erp');
    const root = `127.0.0.1:${port}/erp`;
    const migrationUrl = `postgresql://postgres:postgres@${root}`;
    await runMigrations(migrationUrl);
    const migrationPool = createMigrationPool(migrationUrl);
    try {
      await seedDatabase(migrationPool);
    } finally {
      await migrationPool.end();
    }

    return {
      migrationUrl,
      appUrl: `postgresql://erp_app:erp_app@${root}`,
      workerUrl: `postgresql://erp_worker:erp_worker@${root}`,
      stop: async () => {
        await stopDatabase().catch(() => undefined);
        await removeDatabaseDirectory(databaseDir);
      },
    };
  } catch (error) {
    await stopDatabase().catch(() => undefined);
    await removeDatabaseDirectory(databaseDir);
    throw error;
  }
}

// Windows may keep a handle on postgres.exe after the server reports shutdown.
// Cleanup is best-effort: a stale temp directory must never fail a test run.
async function removeDatabaseDirectory(directory: string): Promise<void> {
  try {
    await rm(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 });
  } catch (error) {
    console.warn(`Unable to remove embedded PostgreSQL directory ${directory}`, error);
  }
}
