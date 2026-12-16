import { Pool, types, type PoolClient, type PoolConfig } from 'pg';

// Accounting dates are calendar dates, not instants. Returning Date objects
// would shift the day across time zones when formatted as ISO strings.
types.setTypeParser(1082, (value: string) => value);

export const APP_POOL = Symbol('APP_POOL');
export const WORKER_POOL = Symbol('WORKER_POOL');

export function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function createPool(config: PoolConfig): Pool {
  const pool = new Pool(config);
  pool.on('error', (error) => {
    console.error('PostgreSQL pool error', error);
  });
  return pool;
}

export function createAppPool(): Pool {
  return createPool({ connectionString: requiredEnvironment('DATABASE_URL'), max: 10 });
}

export function createWorkerPool(): Pool {
  return createPool({ connectionString: requiredEnvironment('WORKER_DATABASE_URL'), max: 4 });
}

export function createMigrationPool(connectionString = requiredEnvironment('MIGRATION_DATABASE_URL')): Pool {
  return createPool({ connectionString, max: 2 });
}

export async function withTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function withTenantTransaction<T>(
  pool: Pool,
  tenantId: string,
  work: (client: PoolClient) => Promise<T>,
  isolation: 'read committed' | 'repeatable read' = 'read committed',
): Promise<T> {
  return withTransaction(pool, async (client) => {
    if (isolation === 'repeatable read') await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await client.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
    return work(client);
  });
}

export function poolConfig(connectionString: string): PoolConfig {
  return { connectionString, max: 4 };
}
