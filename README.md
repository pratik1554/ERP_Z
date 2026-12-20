# ERP — Financial Control Plane

A runnable vertical slice of the ERP baseline: NestJS/Fastify, PostgreSQL 18.7, Zod/OpenAPI 3.1, React/Mantine, and a worker process. The existing DNS repository is not used or modified.

## Implemented in this slice

- Tenant resolution from authenticated memberships.
- Password enrollment, expiring sessions, administrator-managed roles and suspension, and OpenID Connect SSO.
- PostgreSQL Row-Level Security with transaction-local tenant context.
- Constrained `finance.post_journal` PostgreSQL function.
- Exact decimal-string journal lines and balanced-entry enforcement.
- Gapless journal numbering per tenant, series, and fiscal year.
- Idempotency records committed atomically with the journal.
- Reversal by linked reposting; posted journals are never updated.
- Fiscal-period lifecycle: creation, overlap exclusion, chronological hard close, controlled reopen, and posting rejection for closed periods.
- Profit-and-loss and balance-sheet statements with balanced-assets verification.
- Atomic audit event and outbox event in the same transaction.
- Per-tenant, per-day hash-chained audit streams and verification.
- Signed audit checkpoints: canonical snapshot, SHA-256 hash chain, HMAC-SHA256 signature, append-only storage, and combined integrity verification.
- Filtered audit-event queries and checkpoint inspection in the API and UI.
- Ed25519-signed evidence exports, offline verification, and optional KMS/S3 Object Lock anchoring.
- Journal register with date filters, reversal state, linked corrections, and line-level inspection.
- Trial balance from posted journal lines.
- OpenAPI 3.1 generated from Zod DTOs and a generated browser client.
- Real-PostgreSQL integration tests, including cross-tenant denial, period controls, statement math, checkpoint tamper detection, and append-only enforcement.
- Inventory warehouses/items, immutable movements, moving weighted-average costs and automatic inventory journals. See [valuation and opening balances](docs/inventory-valuation.md).
- Procurement suppliers, purchase-order approval/cancellation, partial goods receipts, over-receipt protection, and atomic stock receipts.
- [Banking & Treasury](docs/banking-and-treasury.md) with CSV and Excel import, transfers, fee and interest journals, matching and reconciliation history.
- [Tax management](docs/tax-management.md) with effective rates, invoice postings and ledger reconciliation.
- [Returns and notes](docs/returns-and-notes.md) for purchases and sales, including linked supplier debits, customer credits and refund balances.
- [Supplier invoicing and payables](docs/supplier-payables.md) with automatic clearing of 2100, supplier payments and historical aging.
- Sales customers, sales-order approval/cancellation, partial shipments, over-shipment protection, and automatic stock issues with COGS posted at shipment.
- Sales invoicing from shipments with receivable/revenue journal posting in the same transaction, partial customer receipts against invoices with overpayment protection, invoice cancellation by reversing journal, and AR aging by customer.
- Write-path hardening: posting functions convert line input to typed rows once and build each audit snapshot once; audit events and checkpoints reject update, delete and truncate; application sessions time out on lock waits and return a retryable error.
- [Phase A hardening](docs/hardening.md): idempotent approve/cancel, master-data and period endpoints; stable client idempotency keys and real date defaults; retained-earnings year-end close; HTTP security headers and rate limiting.
- [Master data and maintenance](docs/master-data.md): editable tenant legal profile, chart of accounts, customers, suppliers, items and warehouses with optimistic concurrency, audit events and a Settings workspace.

## Deliberately not claimed as complete

This is a vertical control slice, not a production ERP. The following controls and modules are still ahead:

- A real identity provider registration and external archive credentials, retention policy and live verification are deployment-specific. See [Identity and audit operations](docs/identity-audit.md).
- Full audit coverage for every administrative, security, migration, and read/export action.
- Jurisdiction-specific tax filing, statutory integrations, migration tooling, and production close.
- pg-boss adoption; the current worker uses the outbox functions directly.
- Infrastructure deployment, PITR restore drills, and load testing on production-sized hardware. `pnpm load` measures this machine only.
- Playwright browser tests and accessibility automation.

## Project statistics

| Metric | Value |
| --- | --- |
| Source files (apps, modules, packages) | 137 |
| Source lines | 34,476 |
| SQL migrations | 16 |
| Documented API paths | 71 |
| Test files | 14 (10 API integration, 4 web) |

## Screenshots

Captured screenshots of the running workspace live in `docs/screenshots/` and are embedded here.
The app runs locally at <http://127.0.0.1:5173/>; see [screenshots](docs/screenshots/README.md) for the capture checklist.

<!--
![General ledger](docs/screenshots/ledger.png)
![Sales and receivables](docs/screenshots/sales.png)
-->

## Repository layout

```text
apps/
  api/                 NestJS composition root, OpenAPI generation, HTTP tests
  web/                 React/Mantine workspace with finance, inventory, procurement, sales, and audit tabs
  worker/              Outbox worker entrypoint
modules/
  platform/            Authentication, roles, audit queries, checkpoints, correlation, errors
  finance/             Journal posting, reversal, accounts, periods, statements
  inventory/           Warehouses, items, stock ledger, and balances
  procurement/         Suppliers, orders, receipts, invoices, payments and AP aging
  sales/               Customers, sales orders, and shipments
packages/
  contracts/           Zod API contracts and shared types
  db/                  Pool, tenant transactions, SQL migrations, seed
  kernel/              UUIDs, money, request hashing, domain errors
  testing/             Real PostgreSQL 18.7 test harness
```

## Prerequisites

- Node.js 26.14+; 26.15.0 is the pinned production target (`.nvmrc`).
- pnpm 12.29.0.
- Docker is optional for local development and is the normal PostgreSQL path.
- Integration tests do not need Docker: they start a real PostgreSQL 18.7 binary through `embedded-postgres`.

## Local deployment on Windows x64

After `pnpm.cmd install --frozen-lockfile` and `pnpm.cmd build`, double-click
`Start ERP.cmd` or run the following commands from the repository:

```powershell
pnpm.cmd local:start
pnpm.cmd local:status
```

Open <http://127.0.0.1:5173/>. The compiled web client and API share that address.
The worker and PostgreSQL 18.7 start in the background. Starting again checks the
running instance. Select **Activate account or reset password** and enter
`dev-admin@example.test`, the one-time code in
`%LOCALAPPDATA%\ERP-Financial-Control\activate-dev-admin@example.test.txt`,
and your new password. Under **Users & permissions**, issue separate activation
codes for the other users. Desktop mode disables development tokens.

- Readiness: <http://127.0.0.1:5173/api/v1/ready>. API docs: <http://127.0.0.1:5173/docs>.
- `pnpm.cmd local:stop` shuts down the API, worker and database. Start again after a Windows restart.
- Keep the repository, compiled files and installed dependencies in place.
  Stop the app before rebuilding, updating, or running the Vite dev server on port 5173.
- Data, `installation.key`, `application.log` and `postgres.log` are under
  `%LOCALAPPDATA%\ERP-Financial-Control`. Back up the entire directory while
  stopped and protect the key; it is needed for database access and audit verification.
- Both the web server and PostgreSQL (port 55432) listen on IPv4 loopback only.
  `pnpm.cmd dev:embedded` uses a separate disposable database.

## Development quick start

### 1. Install and build

```powershell
pnpm install
pnpm build
```

### 2. Start PostgreSQL and apply the schema

```powershell
Copy-Item .env.example .env
docker compose up -d postgres
pnpm migrate
pnpm seed
```

`AUDIT_CHECKPOINT_SECRET` must be at least 32 characters. In production it belongs in a secrets manager and must not be shipped with the application image.

If Docker is unavailable, start a real embedded PostgreSQL instance together with the applications:

```powershell
pnpm dev:embedded
```

Or run only the integration suite, which starts and migrates its own real PostgreSQL instance:

```powershell
pnpm --filter @erp/api test
```

### 3. Run the applications

```powershell
pnpm dev
```

- Web: <http://127.0.0.1:5173>
- API: <http://127.0.0.1:3000/api/v1>
- OpenAPI UI: <http://127.0.0.1:3000/docs>

Development sign-in emails:

- `dev-accountant@example.test`
- `dev-admin@example.test`
- `dev-auditor@example.test`
- `other-admin@example.test` for the second tenant

Development tokens require explicit `AUTH_MODE=development`, non-production Node mode and a seeded identity.

## Verify

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

The integration suite proves:

1. Public health and protected financial routes.
2. Balanced journal posting.
3. Idempotent response replay and request-hash conflict.
4. Unbalanced-entry rejection and rejection of JSON-number money.
5. Closed-period rejection without consuming a journal number.
6. Linked reversal and zero net account balances.
7. Cross-tenant denial through both API membership checks and RLS.
8. Role-based write denial and admin/auditor-only audit reads.
9. Direct audit mutation denial and tamper detection.
10. Outbox claim and publication through the worker role.
11. Profit-and-loss and balance-sheet math, including balance-sheet equality.
12. Period creation, overlap rejection, chronological close/reopen, and admin-only period control.
13. Signed checkpoint creation, hash/signature verification, tamper detection, append-only denial, and cross-tenant hiding.
14. Bounded audit-event filtering by action prefix.
15. Journal register ordering, date filters, decimal-string lines, and tenant isolation.
16. User lifecycle, session revocation, failed audit rollback, OIDC and independently signed evidence exports.
17. Inventory posting, balance enforcement, concurrent idempotency, and append-only stock permissions.
18. Procurement order lifecycle, partial receipts, over-receipt rollback, stock integration, and tenant isolation.
19. Sales order lifecycle, partial shipments, concurrent idempotency, insufficient-stock rollback, stock integration, and tenant isolation.
20. Gapless journal numbering and a valid audit chain after 40 concurrent journal posts, and a retryable error when a write waits on a busy audit stream.
21. Sales invoicing with ledger posting and double-invoice protection, partial customer receipts and overpayment rejection, invoice cancellation reversal with zero net balances, closed-period rollback without consuming an invoice number, and AR aging.
21. Rejection of update, delete and truncate on audit events and checkpoints, including for the database owner.

## Measure concurrent writes

```powershell
pnpm load
```

This starts a disposable embedded PostgreSQL, posts 5,000 journals through 20 sessions for a single tenant and then the same number spread across ten tenants, and checks journal numbering and audit chains afterwards. It prints writes per second and latency percentiles for each case. Set `ERP_LOAD_CONNECTIONS`, `ERP_LOAD_WRITES` and `ERP_LOAD_TENANTS` to change the run. The database and the load generator share one machine, so treat the numbers as a lower bound.

## Security and accounting boundaries

- Money is a decimal string at API, UI, service, and database boundaries.
- Controllers contain no posting SQL.
- The application role receives read permissions only on permitted tables; posting is executed through the database function.
- Journal, audit, idempotency, and outbox writes commit atomically.
- RLS uses `set_config('app.tenant_id', tenantId, true)` inside every tenant transaction.
- Checkpoint documents are canonical JSON; the hash covers the document plus the previous checkpoint hash, and the HMAC signature covers the same material.
- Checkpoint rows reject UPDATE and DELETE through both permissions and a database trigger.
- Development role passwords in the migration are local-only bootstrap credentials and must be replaced by the deployment role-provisioning process.
- Pino/OTel logs are operational telemetry, not the evidentiary audit trail.

## Adding a module

1. Define aggregates, invariants, permissions, and audit event types.
2. Create a workspace package with only public-contract dependencies.
3. Add additive SQL migrations and RLS policies.
4. Add Zod contracts, Nest controllers, jobs, events, and read models.
5. Add the inherited RLS/idempotency/audit/invariant tests.
6. Add permission-aware UI routes and generated client usage.
7. Register behind a tenant feature flag.
8. Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build`.

See `docs/adr/` for the architectural decisions.

## Licence

ERP_Z is licensed under the [Apache License 2.0](LICENSE). Copyright 2026 the ERP_Z project.
