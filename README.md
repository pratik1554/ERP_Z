<div align="center">

# ERP_Z

### Financial control, inventory and operations in one workspace

A multi-tenant ERP built on a double-entry financial spine, with inventory valuation, manufacturing/BOM costing, procurement, sales, returns, tax management, banking, HR & payroll, year-end closing and tamper-evident audit.

![ERP_Z banner](docs/screenshots/banner.png)

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18.7-336791?logo=postgresql&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)

</div>

---

## What is ERP_Z?

ERP_Z is a runnable financial-control platform that keeps accounting, stock, purchasing, sales and audit in the same transactional system. It is designed around a simple rule: **financial state changes must be posted through constrained database functions, with tenant isolation, idempotency and an audit trail in the same transaction.**

The project is a production-minded vertical slice, not a claim of a complete commercial ERP. It includes the core controls needed to operate a small distribution business and a clear roadmap for the remaining modules.

### Why it exists

Most small ERP implementations separate accounting, inventory and operations, then reconcile them later. ERP_Z posts the accounting impact at the moment the business event happens:

- a stock receipt values inventory and credits GRNI;
- a supplier invoice clears GRNI and records input tax;
- a shipment issues stock at weighted-average cost and posts COGS;
- a sales invoice posts receivables, revenue and output tax;
- a return restores or removes stock and creates the matching financial note;
- a bank reconciliation compares statement lines with ledger lines without creating duplicate journals;
- a production order issues components to work in progress and receives finished goods at weighted-average cost, writing scrap to variance;
- a monthly payroll run computes statutory deductions and posts one balanced journal;
- a year-end close zeros the P&L into retained earnings and preserves the closing snapshot.

## Implemented modules

| Area | Capabilities |
| --- | --- |
| **Dashboard** | Live KPI overview — trial balance, cash & bank, receivables, payables, net tax this month, stock value — with quick actions and largest account balances |
| **Financial spine** | Double-entry journals, exact decimal strings, balanced-entry enforcement, gapless numbering, linked reversals, fiscal periods, trial balance, P&L and balance sheet, plus multi-currency reporting with exchange rates (journals stay in base currency) |
| **Identity & tenancy** | Password and OIDC sign-in, expiring sessions, administrator-managed roles, tenant memberships, PostgreSQL RLS |
| **Audit evidence** | Append-only events, per-tenant daily hash chains, signed checkpoints, integrity verification, offline evidence export |
| **Inventory** | Warehouses, items, immutable receipts/issues/transfers, moving weighted-average valuation, audited opening balances |
| **Manufacturing** | Versioned bills of materials, production orders issuing components to WIP, finished-goods receipt at weighted-average cost, scrap variance write-off and cancel-before-start controls |
| **Procurement** | Suppliers, purchase orders, approval, partial receipts, GRNI clearing, supplier invoices, payments and AP aging |
| **Sales** | Customers, sales orders, approval, partial shipments, COGS posting, invoices, receipts and AR aging, searchable registers with CSV import/export |
| **Returns & notes** | Purchase and sales returns, supplier debit notes, customer credit notes, proportional tax reversal and refund balances |
| **Taxes** | Effective-dated tax codes and rates, mixed per-line rates, invoice tax snapshots, append-only tax ledger with GL reconciliation, CSV export |
| **Banking & Treasury** | CSV/XLSX statement import, matching, reconciliation, transfers, fees and interest |
| **HR & payroll** | Employee master data, leave requests with approval, monthly payroll runs with simplified PF/ESI/PT/TDS deductions posting one balanced journal |
| **Year-end** | Readiness checks, versioned preview, closing journal to retained earnings, controlled reopen |
| **Master data** | Company legal profile, chart of accounts, customer/supplier/item/warehouse maintenance with optimistic concurrency |
| **Hardening** | Idempotent lifecycle writes, stable client retry keys, HTTP security headers, rate limiting, lock timeouts |

## Screenshots

### Dashboard

![Dashboard](docs/screenshots/dashboard.png)

### Sign in

![Sign in](docs/screenshots/login.png)

### General ledger

![General ledger](docs/screenshots/ledger.png)

### Procurement

![Procurement](docs/screenshots/procurement.png)

### Sales

![Sales](docs/screenshots/sales.png)

### Inventory

![Inventory](docs/screenshots/inventory.png)

### Tax register

![Tax register](docs/screenshots/taxes.png)

More screenshots — Banking & Treasury, Year-end, Settings, Audit, Reports and Returns — are in the [screenshot gallery](docs/screenshots/README.md).

## Architecture at a glance

```mermaid
flowchart LR
  Web[React + Mantine] -->|OpenAPI client| API[NestJS + Fastify]
  API -->|tenant transaction| DB[(PostgreSQL 18.7)]
  API --> Audit[Audit + outbox]
  Worker[Outbox worker] --> DB
  DB --> RLS[Row-level security]
  DB --> Posting[SECURITY DEFINER posting functions]
  Posting --> Finance[finance.post_journal]
```

- **API:** NestJS controllers contain no posting SQL. Services call constrained PostgreSQL functions.
- **Database:** every tenant table has RLS; financial writes run through `SECURITY DEFINER` functions with a pinned `search_path`.
- **Contracts:** Zod schemas generate OpenAPI 3.1 and the browser client.
- **Worker:** claims transactional outbox events and marks them published.
- **Web:** React/Mantine workspace with role-aware navigation and URL-addressable tabs.

See [architecture](docs/architecture.md) for the full request lifecycle and transaction boundaries.

## Technology stack

- **Backend:** Node.js 26, NestJS 11, Fastify 5, PostgreSQL 18.7
- **Frontend:** React 19, Mantine 9, TanStack Query/Router, Tabler icons
- **Contracts:** Zod 4, OpenAPI 3.1, generated TypeScript client
- **Database:** SQL migrations, PL/pgSQL posting functions, RLS, numeric decimal types
- **Testing:** Vitest, real embedded PostgreSQL, Fastify injection tests, server-rendered web tests

## Project statistics

| Metric | Value |
| --- | ---: |
| Source files | 185 |
| Source lines | 40,357 |
| SQL migrations | 23 |
| Documented API paths | 83 |
| Workspace screens | 16 |
| API integration test files | 12 |
| Web test files | 6 |
| API integration tests | 88 |
| Web tests | 18 |

## Quick start

### Windows desktop

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
pnpm.cmd local:start
```

Open <http://127.0.0.1:5173/>. The compiled web client, API, worker and PostgreSQL start together. Use **Activate account or reset password** with the one-time code in `%LOCALAPPDATA%\ERP-Financial-Control\activate-dev-admin@example.test.txt`.

### Development

```powershell
pnpm install
pnpm build
pnpm dev:embedded
```

Or use Docker PostgreSQL:

```powershell
Copy-Item .env.example .env
docker compose up -d postgres
pnpm migrate
pnpm seed
pnpm dev
```

### Verification

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm audit --prod --audit-level=high
```

The integration suite starts a real PostgreSQL 18.7 instance and exercises tenant isolation, period controls, posting invariants, inventory, manufacturing, procurement, sales, taxes, treasury, HR & payroll, year-end and master-data maintenance.

## Security and accounting boundaries

- Money is an exact decimal string at API, UI, service and database boundaries.
- Financial writes only through `finance.post_journal`.
- Audit events, idempotency records and outbox events commit atomically with the posting.
- Posted journals are never updated; corrections are linked reversals.
- Tenant context is set inside every tenant transaction and enforced by RLS.
- Idempotency keys are hash-checked and replayed; lifecycle writes use the same guarantees.
- Audit events and checkpoints reject update, delete and truncate.
- Desktop database roles use key-derived passwords; production deployments must provision and rotate their own roles.

## Local upgrade

Read [the release and recovery guide](docs/release-controls.md) before upgrading. The desktop launcher migrates its database on startup. Back up the stopped installation first. Migrations 017–020 add customer credit controls, mixed-rate invoices, domestic GST register fields and independent order approval. Migration 021 adds the exchange rate history for management reports. Migrations 022–023 add HR & payroll and manufacturing/BOM.

## Current status and roadmap

**Implemented:** dashboard KPIs, financial spine with multi-currency reporting, inventory, manufacturing/BOM with WIP costing, procurement, sales with searchable registers and CSV import/export, returns/notes, mixed-rate per-line taxes with GST register fields, customer credit controls, treasury, HR & payroll, year-end, master-data maintenance, Phase A hardening and the UI convergence pass.

**Next:** statutory GST and payroll filing, e-invoice integration, foreign-currency settlement, multi-level BOMs with routing and partial completions, cross-module drill-downs, dashboard customisation and accessible browser coverage. See [multi-currency management reports](docs/reporting-currencies.md) for effective-dated rates, revised statements and exports.

See the [product review](docs/product-review.md) and [verification record](docs/verification.md) for the detailed analysis and evidence.

## Documentation

- [Architecture](docs/architecture.md)
- [Product review and roadmap](docs/product-review.md)
- [Verification](docs/verification.md)
- [Inventory valuation](docs/inventory-valuation.md)
- [Manufacturing](docs/manufacturing.md)
- [Supplier payables](docs/supplier-payables.md)
- [Returns and notes](docs/returns-and-notes.md)
- [Tax management](docs/tax-management.md)
- [Banking & Treasury](docs/banking-and-treasury.md)
- [HR & payroll](docs/hrms-payroll.md)
- [Master data](docs/master-data.md)
- [Phase A hardening](docs/hardening.md)
- [Screenshot gallery](docs/screenshots/README.md)

## License

ERP_Z is licensed under the [Apache License 2.0](LICENSE).
