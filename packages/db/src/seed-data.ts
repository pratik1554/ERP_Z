import type { Pool } from 'pg';

export const seedIds = {
  tenantA: '01900000-0000-7000-8000-000000000001',
  tenantB: '01900000-0000-7000-8000-000000000002',
  admin: '01900000-0000-7000-8000-000000000011',
  accountant: '01900000-0000-7000-8000-000000000012',
  auditor: '01900000-0000-7000-8000-000000000013',
  otherAdmin: '01900000-0000-7000-8000-000000000014',
  cashA: '01900000-0000-7000-8000-000000000101',
  receivableA: '01900000-0000-7000-8000-000000000102',
  payableA: '01900000-0000-7000-8000-000000000103',
  equityA: '01900000-0000-7000-8000-000000000104',
  revenueA: '01900000-0000-7000-8000-000000000105',
  expenseA: '01900000-0000-7000-8000-000000000106',
  cashB: '01900000-0000-7000-8000-000000000201',
  receivableB: '01900000-0000-7000-8000-000000000202',
  payableB: '01900000-0000-7000-8000-000000000203',
  equityB: '01900000-0000-7000-8000-000000000204',
  revenueB: '01900000-0000-7000-8000-000000000205',
  expenseB: '01900000-0000-7000-8000-000000000206',
} as const;

const accounts = [
  ['1000', 'Cash', 'asset'],
  ['1100', 'Accounts Receivable', 'asset'],
  ['2000', 'Accounts Payable', 'liability'],
  ['3000', 'Retained Earnings', 'equity'],
  ['4000', 'Revenue', 'revenue'],
  ['5000', 'Cost of Goods Sold', 'expense'],
] as const;

const accountIdsByTenant: Record<string, readonly string[]> = {
  [seedIds.tenantA]: [
    seedIds.cashA,
    seedIds.receivableA,
    seedIds.payableA,
    seedIds.equityA,
    seedIds.revenueA,
    seedIds.expenseA,
  ],
  [seedIds.tenantB]: [
    seedIds.cashB,
    seedIds.receivableB,
    seedIds.payableB,
    seedIds.equityB,
    seedIds.revenueB,
    seedIds.expenseB,
  ],
};

export async function seedDatabase(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO platform.tenants (id, name, base_currency, timezone)
       VALUES ($1, 'Acme Distribution', 'INR', 'Asia/Kolkata'),
              ($2, 'Other Tenant', 'INR', 'Asia/Kolkata')
       ON CONFLICT (id) DO NOTHING`,
      [seedIds.tenantA, seedIds.tenantB],
    );

    const users = [
      [seedIds.admin, 'dev-admin', 'dev-admin@example.test', 'Development Admin'],
      [seedIds.accountant, 'dev-accountant', 'dev-accountant@example.test', 'Development Accountant'],
      [seedIds.auditor, 'dev-auditor', 'dev-auditor@example.test', 'Development Auditor'],
      [seedIds.otherAdmin, 'other-admin', 'other-admin@example.test', 'Other Tenant Admin'],
    ];
    for (const [id, subject, email, displayName] of users) {
      await client.query(
        `INSERT INTO platform.users (id, auth_subject, email, display_name)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO NOTHING`,
        [id, subject, email, displayName],
      );
    }

    const memberships = [
      [seedIds.tenantA, seedIds.admin, 'tenant_admin'],
      [seedIds.tenantA, seedIds.accountant, 'accountant'],
      [seedIds.tenantA, seedIds.auditor, 'auditor'],
      [seedIds.tenantB, seedIds.otherAdmin, 'tenant_admin'],
    ];
    for (const [tenantId, userId, role] of memberships) {
      await client.query(
        `INSERT INTO platform.tenant_memberships (tenant_id, user_id, role, is_default)
         VALUES ($1, $2, $3, true)
         ON CONFLICT (tenant_id, user_id) DO NOTHING`,
        [tenantId, userId, role],
      );
    }

    for (const [tenantId, ownerId] of [
      [seedIds.tenantA, seedIds.admin],
      [seedIds.tenantB, seedIds.otherAdmin],
    ] as const) {
      const accountIds = accountIdsByTenant[tenantId]!;
      for (const [index, [code, name, type]] of accounts.entries()) {
        await client.query(
          `INSERT INTO finance.accounts (id, tenant_id, code, name, type, created_by)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tenant_id, code) DO NOTHING`,
          [accountIds[index], tenantId, code, name, type, ownerId],
        );
      }
    }

    for (const tenantId of [seedIds.tenantA, seedIds.tenantB]) {
      for (const [year, status] of [[2025, 'hard_closed'], [2026, 'open'], [2027, 'open']] as const) {
        await client.query(
          `INSERT INTO finance.fiscal_periods (id, tenant_id, fiscal_year, start_date, end_date, status)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT DO NOTHING`,
          [
            `01900000-0000-7000-8000-${String(500000 + year * 10 + (tenantId === seedIds.tenantA ? 0 : 1)).padStart(12, '0')}`,
            tenantId,
            year,
            `${year}-01-01`,
            `${year}-12-31`,
            status,
          ],
        );
        await client.query(
          `INSERT INTO finance.numbering_series (tenant_id, series, fiscal_year, next_number)
           VALUES ($1, 'journal', $2, 1)
           ON CONFLICT (tenant_id, series, fiscal_year) DO NOTHING`,
          [tenantId, year],
        );
      }
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
