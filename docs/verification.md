# Financial-control verification

## Automated evidence

Standard verification commands

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm audit --prod --audit-level=high
```

Latest full run on 2026-12-21 (Node 26.14.0, pnpm 12.29.0, PostgreSQL 18.7):

- Dependency boundaries: no violations (254 modules, 284 dependencies).
- Typecheck and build: all 12 workspace tasks passed; OpenAPI 3.1 and browser client regenerated.
- Tests: all 22 test tasks passed — 88 API tests across 12 files, 18 web tests and 9 unit tests across the kernel, platform and testing packages.
- Production dependency audit: no known vulnerabilities.
- HR & payroll (`022_hrms.ts`, 3 API tests): employee creation with unique codes and role checks, weekday leave counting with single-decision approval, payroll statutory deductions and one balanced journal.
- Manufacturing (`023_manufacturing.ts`, 4 API tests): one active BOM version at a time and stale versions not orderable, self-reference and duplicate-line rejection, WIP issue and finished-goods receipt at consumed cost, scrap written to 5200, insufficient-stock and cancel-before-start controls, planning blocked for deactivated finished items, completion quantity invariant, closed/missing period handling, idempotent replay, auditor read and cross-tenant denial.
- Manufacturing workspace (2 web tests): versioned BOM list with active/inactive status, per-line warehouse and BOM version on orders, cancel reason display, and write controls hidden from auditors.
- Migration integration test rolls all migrations through 023 down and back up. The local desktop database was upgraded by rolling 023 down and up; readiness returned HTTP 200.
- Earlier browser checks confirmed the HR & Payroll and Manufacturing tabs render in the live workspace.

Results verified on 2026-12-20 with Node 26.14.0, pnpm 12.29.0, and PostgreSQL 18.7:

- Dependency boundaries: no violations (179 modules, 154 dependencies).
- Unit tests: 5 passing money/request-hash tests.
- API integration tests: 74 passing across 9 files on real PostgreSQL 18.7, including a local OpenID Connect issuer with RSA-signed tokens, 27 Inventory/Procurement/Sales tests, concurrent write-path tests, year-end closing, and Phase A lifecycle idempotency.
- Seven of the API tests cover tax scheduling, access controls, invoice and note postings, reconciliation, retries, concurrent requests and rollback. Three web tests cover tax previews and workspace rendering.
- Banking & Treasury coverage includes six API tests for permissions, tenant isolation, matching, concurrency, opening balances, journal rollback and historical snapshots. A seventh integration test reconciles AP and AR without additional journals. Five web tests cover statement date defaults, CSV, an XLSX fixture, input errors and auditor visibility.
- Browser check on isolated PostgreSQL with the compiled client. Imported two sample transactions, posted a 12.50 charge and 15.00 of interest, and finalized at 2.50 with no unmatched rows or browser warnings. Fixed the blank first start date observed during that check and added automated coverage.
- Desktop owner recovery has a separate isolated PostgreSQL test. Its deadline is checked against the issuing database clock.
- Archive adapter: one test using simulated AWS clients and local RSA signatures. No live cloud account was used.
- Migration integration test: all migrations through 015 roll down and back up, including identity, inventory, procurement, sales, write-path hardening, sales invoicing, inventory valuation, supplier payables, returns, tax, treasury, year-end and hardening schemas.
- Phase A hardening: four lifecycle-idempotency integration tests (master-data create, approve/cancel replay and conflict, period transition replay and failure rollback, warehouse replay), two HTTP-hardening tests (security headers, credential rate limiting), and the year-end suite now asserts retained-earnings account 3100. See [hardening](hardening.md).
- Phase B master data: five integration tests cover customer/supplier/item/warehouse updates with stale-version rejection, cross-tenant denial, administrator-only chart-of-accounts writes, tenant-profile updates with role checks, and auditor read-only access. Two web tests cover the Settings workspace. See [master data](master-data.md).
- UI convergence: URL-addressable workspace tabs with back-button support, tabs mounted on first visit (no query burst at sign-in), a session-expiry warning, grouped/fixed-decimal money display in statements and the ledger, keyboard-operable audit rows, all validation issues shown instead of only the first, and consistent numeric table headers.
- Desktop migration 006 to 012 on 2026-12-20. Verified the offline backup with SHA-256 and ran recovery and all six pending migrations on a restored copy before upgrading the desktop. Existing journal, audit, stock entry and goods receipt counts were preserved. Readiness returned HTTP 200 and the desktop sign-in page loaded.
- Browser verification on an isolated instance using the same compiled client. Checked inventory, payables, sales and returns screens. An administrator saved a rate and selected it on a sales invoice. An auditor could view the saved schedule without the add button. No browser warnings or errors were observed.
- Earlier desktop upgrade: backup taken before migration. Verified readiness and rejection of the demo-token endpoint. Tested user creation, activation and auditor access on an isolated database with the compiled web application.
- Browser smoke test: sign-in as accountant and admin, journal posting, journal detail inspection, journal register, trial balance, profit and loss, balance sheet, period create/close/reopen, checkpoint creation and inspection, filtered audit events, and integrity verification. No console errors or warnings.
- OpenAPI 3.1 document and browser client types are generated during the build.
- Web build: cache-friendly vendor chunks, all below 500 kB.
- Production dependency audit: no known vulnerabilities.

## Invariants exercised

- Balanced posting and exact decimal-string amounts.
- Rejection of unbalanced entries and JSON-number money.
- Idempotent sequential replay and concurrent duplicate submission.
- Request-hash conflict on idempotency-key reuse.
- Closed-period rejection without consuming a journal number.
- Reversal by linked reposting with zero net account balances.
- Cross-tenant denial by membership checks and PostgreSQL RLS.
- Role-based write denial and audit reads limited to administrators and auditors.
- Direct audit mutation denial and tamper detection.
- Outbox claim and publication through the worker role.
- Profit-and-loss totals and balance-sheet equality from posted movements.
- Period creation, overlap exclusion, chronological hard close, controlled reopen, and admin-only control.
- Signed checkpoint creation with recomputed SHA-256 hash and HMAC-SHA256 signature.
- Checkpoint tamper detection, append-only trigger denial, and cross-tenant hiding.
- Bounded audit-event filtering by action prefix.
- Journal register ordering, date filtering, decimal-string line amounts, and tenant isolation.
- One-time account setup, password changes, administrative resets, self-modification denial, role changes, suspension and session invalidation.
- Rollback of user creation when the audit append fails; credentials excluded from event bodies.
- OpenID discovery, PKCE, nonce, callback binding and replay protection, invalid signature rejection, local role enforcement.
- Signed evidence export, offline verification, detection of altered exports and wrong public keys.
- Archive retention, idempotent publication, rollback detection, and signature failure handling against simulated AWS clients.
- Immutable stock receipts, issues and transfers with exact balances and insufficient-stock rejection.
- Weighted-average valuation, rounding at depletion, journal replay, transfer value conservation, missing-account rollback and one-time audited opening balances.
- Pre-invoice and billed returns, original shipment cost restoration, simultaneous return limits, supplier debit and customer credit notes, refund accounts, settlement limits, historical balances and rollback when a required account is inactive.
- Supplier invoice matching to 2100, non-stock expense allocation, duplicate references, payment races, historical aging and reversal of unpaid invoices.
- Purchase-order approval/cancellation, partial goods receipts, over-receipt rejection and atomic stock integration.
- Sales-order approval/cancellation, partial shipments, over-shipment rejection and atomic stock and COGS posting.
- Business-module idempotent replay, concurrent duplicate submission, request-hash conflicts, RLS isolation, role checks, append-only permissions, and worker outbox publication.
- Posting functions convert the JSON line array into typed rows once and build each audit snapshot once per transaction.
- Audit events and checkpoints reject update, delete and truncate, including for the database owner.
- Concurrent posting keeps journal numbering gapless and the audit chain valid.
- A write waiting on a busy audit stream fails fast with a retryable error.
- Application and worker sessions use lock, statement and idle-in-transaction timeouts.
- Sales invoicing from shipments with receivable/revenue journal posting in the same transaction, double-invoice protection, and cross-tenant denial.
- Partial customer receipts with overpayment and invalid-account rejection, invoice cancellation blocked after receipts, and AR aging buckets.
- Invoice cancellation by reversing journal with zero net account balances; closed-period invoicing rolls back without consuming an invoice number.

## Load measurement

Measured on 2026-12-20 with 5,000 journal posts per scenario on an embedded PostgreSQL 18.7 on the development machine (database and load generator sharing one host):

- One tenant, 20 sessions: 494 writes/s; p50 34.4 ms, p95 46.9 ms, p99 123 ms; no errors.
- Ten tenants, 20 sessions: 1,593 writes/s; p50 10.7 ms, p95 23.2 ms, p99 55.7 ms; no errors.
- Gapless journal numbering and valid audit chains after both runs.

These are lower bounds: a single tenant serializes on the per-tenant audit stream and numbering rows, and the database and generator share hardware.

## Remaining evidence required before production

- Deployment-specific AWS Object Lock and KMS retention and verification checks.
- A live SSO login with the intended identity provider and registered client.
- Browser E2E and accessibility automation.
- Load, restore, and tenant-level recovery drills.
- Full administrative/security audit coverage.
- Jurisdiction-specific tax filing, statutory reporting and data migration.
- Browser E2E coverage for the new Inventory, Procurement, and Sales workspaces.
