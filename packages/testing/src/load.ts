import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { createMigrationPool, seedIds } from '@erp/db';
import { startTestDatabase } from './test-database.js';

// Measures how fast one tenant, and many tenants, can post journals at the same
// time. Each write follows the application pattern: begin, set the tenant,
// call the posting function, commit. The database and this process share one
// machine, so treat the results as a lower bound rather than a capacity limit.

export interface LoadOptions {
  /** Database sessions writing at the same time. */
  connections: number;
  /** Journal posts per scenario. */
  writes: number;
  /** Tenants sharing the writes in the second scenario. */
  tenants: number;
}

export interface LoadResult {
  scenario: 'one tenant' | 'many tenants';
  writes: number;
  seconds: number;
  writesPerSecond: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  /** Failed writes grouped by PostgreSQL or application error code. */
  errors: Record<string, number>;
}

export interface LoadIntegrity {
  tenants: number;
  journals: number;
  gaplessNumbering: boolean;
  auditChainsValid: boolean;
}

export interface LoadReport {
  results: LoadResult[];
  integrity: LoadIntegrity;
}

interface LoadTenant {
  id: string;
  cash: string;
  revenue: string;
}

const businessDate = '2026-12-15';
const requestHash = '0'.repeat(64);
const postSql = `SELECT finance.post_journal(
  $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, NULL, NULL, $12, $13
)`;

function integerOption(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index]!;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

async function postOnce(client: PoolClient, tenant: LoadTenant, index: number): Promise<void> {
  await client.query('BEGIN');
  await client.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenant.id]);
  await client.query(postSql, [
    randomUUID(), randomUUID(), randomUUID(), tenant.id, seedIds.accountant,
    `load-${randomUUID()}`, requestHash, businessDate, `Load journal ${index}`, 'INR',
    JSON.stringify([
      { account_id: tenant.cash, debit: '10.00', credit: '0', description: 'Cash receipt' },
      { account_id: tenant.revenue, debit: '0', credit: '10.00', description: 'Revenue' },
    ]),
    randomUUID(), randomUUID(),
  ]);
  await client.query('COMMIT');
}

async function createLoadTenants(migrationUrl: string, count: number): Promise<LoadTenant[]> {
  const pool = createMigrationPool(migrationUrl);
  const tenants: LoadTenant[] = [];
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (let index = 0; index < count; index++) {
        const tenant: LoadTenant = { id: randomUUID(), cash: randomUUID(), revenue: randomUUID() };
        await client.query(
          `INSERT INTO platform.tenants (id, name, base_currency, timezone)
           VALUES ($1, $2, 'INR', 'UTC')`,
          [tenant.id, `Load tenant ${index}`],
        );
        await client.query(
          `INSERT INTO platform.tenant_memberships (tenant_id, user_id, role, is_default)
           VALUES ($1, $2, 'accountant', false)`,
          [tenant.id, seedIds.accountant],
        );
        await client.query(
          `INSERT INTO finance.accounts (id, tenant_id, code, name, type, created_by)
           VALUES ($1, $2, '1000', 'Cash', 'asset', $3),
                  ($4, $2, '4000', 'Revenue', 'revenue', $3)`,
          [tenant.cash, tenant.id, seedIds.accountant, tenant.revenue],
        );
        await client.query(
          `INSERT INTO finance.fiscal_periods (id, tenant_id, fiscal_year, start_date, end_date, status)
           VALUES ($1, $2, 2026, '2026-01-01', '2026-12-31', 'open')`,
          [randomUUID(), tenant.id],
        );
        await client.query(
          `INSERT INTO finance.numbering_series (tenant_id, series, fiscal_year, next_number)
           VALUES ($1, 'journal', 2026, 1)`,
          [tenant.id],
        );
        tenants.push(tenant);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
  return tenants;
}

async function runScenario(
  scenario: LoadResult['scenario'],
  pool: Pool,
  assignments: LoadTenant[],
  writes: number,
): Promise<LoadResult> {
  const latencies: number[] = [];
  const errors: Record<string, number> = {};
  const perSession = Math.ceil(writes / assignments.length);
  const started = performance.now();

  await Promise.all(assignments.map(async (tenant, session) => {
    const client = await pool.connect();
    try {
      const first = session * perSession;
      const last = Math.min(writes, first + perSession);
      for (let index = first; index < last; index++) {
        const begin = performance.now();
        try {
          await postOnce(client, tenant, index);
        } catch (error) {
          const code = typeof error === 'object' && error !== null && 'code' in error
            ? String(error.code)
            : 'UNKNOWN';
          errors[code] = (errors[code] ?? 0) + 1;
          await client.query('ROLLBACK').catch(() => undefined);
        } finally {
          latencies.push(performance.now() - begin);
        }
      }
    } finally {
      client.release();
    }
  }));

  const seconds = (performance.now() - started) / 1000;
  latencies.sort((left, right) => left - right);
  return {
    scenario,
    writes: latencies.length,
    seconds: round(seconds),
    writesPerSecond: Math.round(latencies.length / seconds),
    p50Ms: round(percentile(latencies, 0.5)),
    p95Ms: round(percentile(latencies, 0.95)),
    p99Ms: round(percentile(latencies, 0.99)),
    maxMs: round(latencies[latencies.length - 1] ?? 0),
    errors,
  };
}

async function verifyIntegrity(migrationUrl: string, tenants: LoadTenant[]): Promise<LoadIntegrity> {
  const pool = createMigrationPool(migrationUrl);
  try {
    const client = await pool.connect();
    try {
      let journals = 0;
      let gaplessNumbering = true;
      let auditChainsValid = true;
      for (const tenant of tenants) {
        await client.query('SELECT set_config($1, $2, false)', ['app.tenant_id', tenant.id]);
        const numbering = await client.query(
          `SELECT count(*)::integer AS entries, min(entry_number)::integer AS first,
                  max(entry_number)::integer AS last
           FROM finance.journal_entries WHERE tenant_id = $1 AND fiscal_year = 2026`,
          [tenant.id],
        );
        const row = numbering.rows[0];
        journals += row.entries;
        if (row.entries > 0 && row.last - row.first + 1 !== row.entries) {
          gaplessNumbering = false;
        }
        const chain = await client.query('SELECT audit.verify_tenant($1) AS result', [tenant.id]);
        if (chain.rows[0]?.result?.valid !== true) {
          auditChainsValid = false;
        }
      }
      return { tenants: tenants.length, journals, gaplessNumbering, auditChainsValid };
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export async function runLoad(options: LoadOptions): Promise<LoadReport> {
  const database = await startTestDatabase();
  try {
    const tenants = await createLoadTenants(database.migrationUrl, options.tenants);
    const pool = new Pool({ connectionString: database.appUrl, max: options.connections });
    let results: LoadResult[];
    try {
      results = [
        await runScenario(
          'one tenant',
          pool,
          Array.from({ length: options.connections }, () => tenants[0]!),
          options.writes,
        ),
        await runScenario(
          'many tenants',
          pool,
          Array.from({ length: options.connections }, (_, session) => tenants[session % tenants.length]!),
          options.writes,
        ),
      ];
    } finally {
      await pool.end();
    }
    return { results, integrity: await verifyIntegrity(database.migrationUrl, tenants) };
  } finally {
    await database.stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runLoad({
    connections: integerOption('ERP_LOAD_CONNECTIONS', 20),
    writes: integerOption('ERP_LOAD_WRITES', 5000),
    tenants: integerOption('ERP_LOAD_TENANTS', 10),
  });
  for (const result of report.results) {
    console.log(
      `${result.scenario}: ${result.writes} writes in ${result.seconds} s `
      + `= ${result.writesPerSecond} writes/s; latency in ms p50 ${result.p50Ms}, `
      + `p95 ${result.p95Ms}, p99 ${result.p99Ms}, max ${result.maxMs}; `
      + `errors ${JSON.stringify(result.errors)}`,
    );
  }
  console.log(
    `Integrity: ${report.integrity.journals} journals across ${report.integrity.tenants} tenants; `
    + `gapless numbering ${report.integrity.gaplessNumbering}; `
    + `audit chains valid ${report.integrity.auditChainsValid}`,
  );
}
