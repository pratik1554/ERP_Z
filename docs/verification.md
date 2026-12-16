# Financial-control verification

## Automated evidence

The following commands pass in the current repository:

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm audit --prod --audit-level=high
```

Results verified on 2026-12-16 with Node 26.14.0, pnpm 12.29.0, and PostgreSQL 18.7:

- Dependency boundaries: no violations (94 modules, 67 dependencies).
- Unit tests: 5 passing money/request-hash tests.
- API integration tests: 16 passing on real PostgreSQL 18.7 (15 financial-spine plus the migration round-trip).
- Migration integration test: both migrations roll down and back up, including the checkpoint table and period-overlap constraint.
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
- Role-based write denial and auditor-only audit reads.
- Direct audit mutation denial and tamper detection.
- Outbox claim and publication through the worker role.
- Profit-and-loss totals and balance-sheet equality from posted movements.
- Period creation, overlap exclusion, chronological hard close, controlled reopen, and admin-only control.
- Signed checkpoint creation with recomputed SHA-256 hash and HMAC-SHA256 signature.
- Checkpoint tamper detection, append-only trigger denial, and cross-tenant hiding.
- Bounded audit-event filtering by action prefix.
- Journal register ordering, date filtering, decimal-string line amounts, and tenant isolation.

## Remaining evidence required before production

- External WORM/KMS checkpoint anchoring and signed evidence export.
- Keycloak production SSO flow.
- Browser E2E and accessibility automation.
- Load, restore, and tenant-level recovery drills.
- Full administrative/security audit coverage.
- Inventory, Procurement, Sales, statutory, and migration slices.
