import { fileURLToPath, pathToFileURL } from 'node:url';
import { runner } from 'node-pg-migrate';
import { requiredEnvironment } from './pool.js';

export async function runMigrations(
  connectionString = requiredEnvironment('MIGRATION_DATABASE_URL'),
  direction: 'up' | 'down' = 'up',
  count = direction === 'up' ? Number.POSITIVE_INFINITY : 1,
): Promise<void> {
  await runner({
    databaseUrl: connectionString,
    dir: fileURLToPath(new URL('../migrations', import.meta.url)),
    direction,
    migrationsTable: 'pgmigrations',
    count,
    log: () => undefined,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runMigrations();
  console.log('Database migrations applied');
}
