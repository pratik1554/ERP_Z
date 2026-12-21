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
  inventoryA: '01900000-0000-7000-8000-000000000107',
  grniA: '01900000-0000-7000-8000-000000000108',
  servicesA: '01900000-0000-7000-8000-000000000109',
  warehouseMainA: '01900000-0000-7000-8000-000000000301',
  warehouseEastA: '01900000-0000-7000-8000-000000000302',
  inventoryB: '01900000-0000-7000-8000-000000000207',
  grniB: '01900000-0000-7000-8000-000000000208',
  servicesB: '01900000-0000-7000-8000-000000000209',
  warehouseMainB: '01900000-0000-7000-8000-000000000311',
  itemA1: '01900000-0000-7000-8000-000000000401',
  itemA2: '01900000-0000-7000-8000-000000000402',
  itemB1: '01900000-0000-7000-8000-000000000411',
  supplierA1: '01900000-0000-7000-8000-000000000501',
  supplierA2: '01900000-0000-7000-8000-000000000502',
  supplierB1: '01900000-0000-7000-8000-000000000511',
  customerA1: '01900000-0000-7000-8000-000000000601',
  customerA2: '01900000-0000-7000-8000-000000000602',
  customerB1: '01900000-0000-7000-8000-000000000611',
} as const;

const accounts = [
  ['1000', 'Cash', 'asset'],
  ['1100', 'Accounts Receivable', 'asset'],
  ['2000', 'Accounts Payable', 'liability'],
  ['3000', 'Owner capital', 'equity'],
  ['4000', 'Revenue', 'revenue'],
  ['5000', 'Cost of Goods Sold', 'expense'],
  ['1200', 'Inventory', 'asset'],
  ['2100', 'Goods received not invoiced', 'liability'],
  ['5100', 'Non-stock purchases', 'expense'],
  ['1150', 'Supplier refunds receivable', 'asset'],
  ['2200', 'Customer refunds payable', 'liability'],
  ['5200', 'Purchase price variance', 'expense'],
  ['1300', 'Input tax credit', 'asset'],
  ['2300', 'Output tax payable', 'liability'],
  ['1010', 'Operating bank', 'asset'],
  ['4100', 'Bank interest income', 'revenue'],
  ['5300', 'Bank charges', 'expense'],
  ['3100', 'Retained earnings', 'equity'],
  ['5400', 'Salaries and wages', 'expense'],
  ['2050', 'Provident fund payable', 'liability'],
  ['2060', 'ESI payable', 'liability'],
  ['2070', 'Professional tax payable', 'liability'],
  ['2080', 'TDS payable', 'liability'],
  ['1210', 'Work in progress', 'asset'],
] as const;

const accountIdsByTenant: Record<string, readonly string[]> = {
  [seedIds.tenantA]: [
    seedIds.cashA,
    seedIds.receivableA,
    seedIds.payableA,
    seedIds.equityA,
    seedIds.revenueA,
    seedIds.expenseA,
    seedIds.inventoryA,
    seedIds.grniA,
    seedIds.servicesA,
    '01900000-0000-7000-8000-000000000110',
    '01900000-0000-7000-8000-000000000111',
    '01900000-0000-7000-8000-000000000112',
    '01900000-0000-7000-8000-000000000113',
    '01900000-0000-7000-8000-000000000114',
    '01900000-0000-7000-8000-000000000115',
    '01900000-0000-7000-8000-000000000116',
    '01900000-0000-7000-8000-000000000117',
    '01900000-0000-7000-8000-000000000118',
    '01900000-0000-7000-8000-000000000119',
    '01900000-0000-7000-8000-000000000120',
    '01900000-0000-7000-8000-000000000121',
    '01900000-0000-7000-8000-000000000122',
    '01900000-0000-7000-8000-000000000123',
    '01900000-0000-7000-8000-000000000124',
  ],
  [seedIds.tenantB]: [
    seedIds.cashB,
    seedIds.receivableB,
    seedIds.payableB,
    seedIds.equityB,
    seedIds.revenueB,
    seedIds.expenseB,
    seedIds.inventoryB,
    seedIds.grniB,
    seedIds.servicesB,
    '01900000-0000-7000-8000-000000000210',
    '01900000-0000-7000-8000-000000000211',
    '01900000-0000-7000-8000-000000000212',
    '01900000-0000-7000-8000-000000000213',
    '01900000-0000-7000-8000-000000000214',
    '01900000-0000-7000-8000-000000000215',
    '01900000-0000-7000-8000-000000000216',
    '01900000-0000-7000-8000-000000000217',
    '01900000-0000-7000-8000-000000000218',
    '01900000-0000-7000-8000-000000000219',
    '01900000-0000-7000-8000-000000000220',
    '01900000-0000-7000-8000-000000000221',
    '01900000-0000-7000-8000-000000000222',
    '01900000-0000-7000-8000-000000000223',
    '01900000-0000-7000-8000-000000000224',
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

    const warehouses = [
      [seedIds.warehouseMainA, seedIds.tenantA, 'MAIN', 'Main Warehouse', seedIds.admin],
      [seedIds.warehouseEastA, seedIds.tenantA, 'EAST', 'East Distribution Hub', seedIds.admin],
      [seedIds.warehouseMainB, seedIds.tenantB, 'MAIN', 'Main Warehouse', seedIds.otherAdmin],
    ] as const;
    for (const [id, tenantId, code, name, createdBy] of warehouses) {
      await client.query(
        `INSERT INTO inventory.warehouses (id, tenant_id, code, name, created_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, code) DO NOTHING`,
        [id, tenantId, code, name, createdBy],
      );
    }

    const items = [
      [seedIds.itemA1, seedIds.tenantA, 'SKU-1001', 'Steel Bearing 6204', 'each', seedIds.admin],
      [seedIds.itemA2, seedIds.tenantA, 'SKU-1002', 'Hydraulic Oil 20L', 'drum', seedIds.admin],
      [seedIds.itemB1, seedIds.tenantB, 'SKU-2001', 'Copper Wire 100m', 'roll', seedIds.otherAdmin],
    ] as const;
    for (const [id, tenantId, sku, name, unit, createdBy] of items) {
      await client.query(
        `INSERT INTO inventory.items (id, tenant_id, sku, name, unit, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (tenant_id, sku) DO NOTHING`,
        [id, tenantId, sku, name, unit, createdBy],
      );
    }

    const suppliers = [
      [seedIds.supplierA1, seedIds.tenantA, 'SUP-001', 'Acme Industrial Supplies', 'orders@acme-supplies.test', 30, seedIds.admin],
      [seedIds.supplierA2, seedIds.tenantA, 'SUP-002', 'Northstar Lubricants', 'sales@northstar.test', 45, seedIds.admin],
      [seedIds.supplierB1, seedIds.tenantB, 'SUP-101', 'Other Tenant Supply Co', 'contact@other-supply.test', 30, seedIds.otherAdmin],
    ] as const;
    for (const [id, tenantId, code, name, email, paymentTermsDays, createdBy] of suppliers) {
      await client.query(
        `INSERT INTO procurement.suppliers (id, tenant_id, code, name, email, payment_terms_days, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, code) DO NOTHING`,
        [id, tenantId, code, name, email, paymentTermsDays, createdBy],
      );
    }

    const customers = [
      [seedIds.customerA1, seedIds.tenantA, 'CUS-001', 'Bharat Engineering Works', 'accounts@bharat-eng.test', 30, seedIds.admin],
      [seedIds.customerA2, seedIds.tenantA, 'CUS-002', 'Deccan Machine Tools', 'finance@deccan-tools.test', 45, seedIds.admin],
      [seedIds.customerB1, seedIds.tenantB, 'CUS-101', 'Other Tenant Customer', 'billing@other-customer.test', 30, seedIds.otherAdmin],
    ] as const;
    for (const [id, tenantId, code, name, email, paymentTermsDays, createdBy] of customers) {
      await client.query(
        `INSERT INTO sales.customers (id, tenant_id, code, name, email, payment_terms_days, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, code) DO NOTHING`,
        [id, tenantId, code, name, email, paymentTermsDays, createdBy],
      );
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
