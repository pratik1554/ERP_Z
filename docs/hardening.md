# Phase A — correctness and hardening

This pass closes the highest-risk gaps found in the deep model/UI audit without
adding new modules. It is additive and backwards compatible.

## Idempotent lifecycle endpoints

Approve/cancel (sales orders, purchase orders, sales invoices, supplier
invoices), master-data creation (customers, suppliers, warehouses, items) and
period transitions (create/close/reopen) previously had **no** idempotency: a
timeout-retry returned a status-conflict error (`INVOICE_NOT_CANCELLABLE`,
`PERIOD_STATUS_UNCHANGED`, `CUSTOMER_EXISTS`, …) instead of replaying the first
result.

Migration `015_hardening.ts` adds two small `SECURITY DEFINER` bookkeeping
functions, `platform.idempotency_begin` and `platform.idempotency_complete`,
that the service layer calls **inside the same tenant transaction** as the
wrapped write (`packages/db/src/idempotency.ts → idempotent()`). A failure of the
wrapped function rolls the idempotency record back too, exactly like the
in-function pattern used by the financial posting functions. The application
role still never writes financial tables directly.

- The `Idempotency-Key` header is **optional** on these endpoints, so existing
  clients keep working. When supplied, retries replay the stored response with
  `idempotentReplay: true`; reusing a key with a different body returns
  `IDEMPOTENCY_CONFLICT`.
- Entity response schemas gained an optional `idempotentReplay` flag.
- Covered by `apps/api/test/lifecycle-idempotency.integration.test.ts`.

## Stable client keys and real date defaults

The older web tabs generated `crypto.randomUUID()` **inside** `mutationFn`, so a
retry minted a new key and defeated the server guarantee. They now use
`usePostingKey()` (`apps/web/src/utils/idempotency.ts`): a key stays constant
across retries of a failed submission and rotates after each success.

Hardcoded December-2026 date defaults (and a FY2028 period default) were replaced
with `today()` / `yearStart()` / `yearEnd()` (`apps/web/src/utils/dates.ts`) so
postings no longer default into wrong or closed periods as real time advances.
The Ledger form now surfaces an accounts-query error instead of showing
"Loading accounts…" forever.

## Year-end closing

- Closing net income now lands in **3100 Retained earnings**, not owner capital
  3000 (renamed "Owner capital"). Migration `014` seeds 3100 for every tenant.
- `unmatched` bank items remain an **informational** review figure, not a hard
  block: cash sales posted by journal legitimately have no bank statement. Draft
  bank statements covering the year are still a hard block.

## HTTP hardening

`apps/api/src/security.ts` (wired in `main.ts`) sets defensive security headers
(`nosniff`, `DENY` framing, `no-referrer`, restrictive Permissions-Policy, COOP/COEP),
`Cache-Control: no-store` on API responses, and an in-memory per-IP rate limit —
600/min globally and 30/min on credential endpoints — returning `429` with
`Retry-After`. It is dependency-free and proportionate to the loopback desktop
posture; a production edge deployment should add a full CSP and a distributed
limiter. Covered by `apps/api/test/security.test.ts`.

## Cleanup

- Removed the unreachable `soft_closed` period state from the CHECK constraint
  and the contract enum (only `open`/`hard_closed` are implemented).
- Desktop DB roles are provisioned with key-derived passwords
  (`packages/testing/src/local.ts`); the literal passwords in migration `001`
  only apply to a fresh dev/Docker bootstrap and must be rotated by the
  deployment role-provisioning process.

## Deferred to later phases (with reasons)

- **Document fiscal year from the covering period** (non-calendar FY): requires
  redefining many large committed posting functions; do it alongside the
  fiscal-year-start configuration in Phase B.
- **Returns reading another actor's idempotency response for original cost**, and
  idempotency-record TTL: store the cost/journal link on the receipt/shipment line
  itself first (Phase B), then add a retention policy that respects it.
- Master-data maintenance APIs, GST localization, multi-currency, dimensions,
  dashboard/routing/drill-downs/export: Phases B–F per the audit roadmap.