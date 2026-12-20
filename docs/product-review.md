# Product review: models, UI/UX and roadmap

A detailed review of the ERP at commit `909178f`, covering the data model,
the web experience, what has shipped, and what remains. It is based on reading
all fourteen-plus migrations, the Zod contracts, the domain services and every
web feature tab, followed by targeted verification of the highest-impact claims
in source and against real PostgreSQL.

## Data model

### Entity inventory

| Schema | Core tables | Notes |
| --- | --- | --- |
| `platform` | tenants, users, tenant_memberships, sessions, idempotency_records | Three fixed roles; per-actor idempotency with hash conflict detection |
| `finance` | accounts, fiscal_periods, numbering_series, journal_entries, journal_lines, year_closings | Double-entry spine, gapless numbering, period locks, year-end snapshots |
| `audit` | audit_streams, audit_events, checkpoints | Daily hash chains, HMAC checkpoints, append-only |
| `events` | outbox | Transactional outbox with worker claim/publish |
| `inventory` | warehouses, items, stock_entries, stock_entry_lines, stock_balances | Weighted-average valuation; value and quantity always move together |
| `procurement` | suppliers, purchase_orders, goods_receipts, invoices, supplier_payments | Partial receipts, GRNI clearing, price variance |
| `sales` | customers, sales_orders, shipments, invoices, customer_receipts | Partial shipments, COGS at shipment, AR aging |
| `adjustments` | documents (+ sources/billed/available views) | Returns, supplier debits, customer credits with refund split |
| `taxes` | tax_codes, tax_rates, tax_ledger | Effective rates, append-only ledger reconciled to the GL |
| `treasury` | statements, items, postings | Bank reconciliation, transfers, fees and interest |

### Strengths

- **Rigorous write path.** Every financial write goes through `SECURITY DEFINER`
  functions with a pinned `search_path`, an explicit tenant-context check, role
  checks, row locks, idempotency records and atomic audit/outbox writes.
  Application roles hold read grants only on financial tables.
- **Correct accounting coupling.** Journals are posted through
  `finance.post_journal`; module functions call it rather than writing finance
  tables directly. Reversals are exact mirrors and can happen once.
- **Concurrency discipline.** Per-tenant numbering rows, period rows, stock
  balances, invoices and tax codes are locked in a deliberate order, with
  advisory locks where cross-entity ordering matters.
- **Tamper evidence.** Audit events are hash-chained per tenant and day and can
  be verified; checkpoints are signed and append-only; evidence export is
  independently verifiable.
- **Valuation integrity.** Stock value is moving-weighted-average at the
  balance level, with full-value flush on the last unit, backdating guards and
  a one-time audited opening.

### Modeling gaps

**P0 (deployment blockers)**

- **Master data was skeletal.** Customers and suppliers had no tax ID, address,
  state or credit limit; items had no HSN/SAC, category or default tax code;
  tenants had no legal name or address for invoices. *Addressed by migration
  016 and the Settings workspace.*
- **No master maintenance APIs.** Before Phase B the only `PATCH` in the backend
  was for users, with no optimistic concurrency on master data. *Addressed by
  016: version-checked updates for tenant, accounts, customers, suppliers,
  items and warehouses, each audited.*
- **GST localization is incomplete.** One tax code and one rate apply to the
  whole invoice, with a single GL leg. Missing: CGST/SGST/IGST components,
  place-of-supply determination from party state/GSTIN, per-line codes and
  mixed rates, reverse charge (a purchase-side output liability), exempt vs
  nil vs "no tax" distinction, tax-inclusive pricing and e-invoice fields.

**P1 (subledger flexibility)**

- One invoice per receipt/shipment; no consolidated invoices, advances,
  multi-invoice payment allocation or payment reversal/bounce.
- No credit-limit enforcement at order approval, dunning, standalone credit
  notes or RMA authorization.
- No discounts or price lists anywhere; only quantity × price.

**P2 (dimensions and finance breadth)**

- Single currency is hard-enforced in `post_journal`; currency columns are
  decorative. Real multi-currency needs FX rates, document/functional split,
  realized and unrealized gain/loss and revaluation.
- No cost centers, projects, branches, budgets, recurring journals, fixed
  assets or depreciation, accrual/deferral schedules.
- Chart of accounts is flat, and standard posting codes are hardcoded in
  functions rather than a per-tenant mapping.

### Tax model specifics

- `taxes.tax_codes` + effective-dated `taxes.tax_rates`, overlap-guarded with a
  per-code lock; `taxes.schedule` supersedes open rates and refuses changes that
  would invalidate posted invoices (`TAX_RATE_USED`).
- Invoices snapshot the code, rate and amount on the header and each line;
  `taxes.tax_ledger` records one append-only row per taxed document, with
  reversal rows on cancellation dated on the reversal journal.
- The register reconciles ledger totals against GL movements on 1300 (input)
  and 2300 (output) in one query, which is a genuinely useful control.
- A zero-rated code records ledger activity while posting no tax journal line,
  which correctly distinguishes zero-rated from untaxed.

### Financial completeness

- **Reversal semantics are strong**: `reverses_entry_id` is unique, reversal
  lines must mirror the original per account, and the original is locked.
- **Period locking** is enforced at posting time. The `soft_closed` state was
  declared but unreachable; Phase A removed it.
- **Year-end** closes P&L into retained earnings (3100, Phase A), hard-closes
  the final period, records an immutable snapshot and posts an exact mirror on
  reopen. Preview versions are content hashes, so stale approvals are rejected.
  Draft bank statements block the close; unmatched bank items are shown for
  review but do not block, because journal-posted cash sales legitimately have
  no statement.

### Security and robustness

- RLS is enabled on every tenant table; views use `security_invoker`.
- **Gaps**: RLS is not forced (the owner bypasses it, mitigated by in-function
  checks), no rate limiting before Phase A (now added), the worker is a stub
  consumer that logs events, and idempotency records have no retention policy.
- **Lifecycle endpoints** (approve/cancel, master create, period transitions)
  lacked idempotency; Phase A added optional-key replay via
  `platform.idempotency_begin/complete`.

## UI/UX

### Design system

The shell is coherent: navy sidebar, teal primary, grouped role-filtered
navigation, mobile drawer, card surfaces and tabular numerals. Weaknesses:

- Two generations of code: older tabs (Ledger, Sales, Procurement, Inventory,
  Periods, Reports, Audit) versus newer ones (Treasury, Taxes, Returns,
  Payables, Year-end, Settings). They differ in form handling, pagination,
  error surfaces and button grammar.
- Four duplicate decimal formatters, four `today()` helpers and three numeric
  alignment idioms existed; Phase A and the convergence pass consolidated the
  dates, alignment and money display.
- Hardcoded hex colors and a forced white card background mean no dark mode
  without migrating to Mantine CSS variables.

### UX patterns per module

- **Forms**: three paradigms coexist - react-hook-form with zodResolver (Ledger,
  Periods), manual `useState` + `safeParse` (Sales, Procurement, Inventory) and
  native form validation (newer tabs). The manual group showed only the first
  issue; the convergence pass now shows all issues.
- **Loading/empty/error**: no skeleton loaders anywhere; errors on queries are
  inline alerts (good), mutation errors are toasts in old tabs and inline in
  newer ones (the latter is better for financial postings).
- **Destructive actions**: reason-required modals are used widely; Year-end is
  the gold standard (reason + review checkbox + version staleness guard).
- **Idempotency keys**: the old tabs generated a new UUID inside `mutationFn`,
  defeating retry safety; Phase A moved them to stable per-form keys that rotate
  after success.
- **Dates**: the old tabs defaulted to a fictional December-2026 timeline (and
  Periods to FY2028); Phase A switched everything to the current date.

### Information architecture

- No dashboard: the app opens on the Ledger.
- No URL state before the convergence pass; tabs are now `?tab=…` with
  back-button support.
- No cross-module drill-downs: journal IDs in tax/stock/payables views are dead
  text; there is no account-ledger view.
- No global search or notification center.

### Data presentation

- Tabular numerals globally; grouping and fixed decimals now applied to
  statements and the ledger via the shared money formatter.
- Remaining: raw six-decimal strings in several registers, no CSV/PDF export of
  any register or statement, stacked order lines inside single table cells, and
  no print stylesheet.

### Accessibility and responsiveness

- Responsive layout is genuinely handled (drawer navigation, collapsing grids,
  scrollable tables).
- Audit rows were click-only; now keyboard operable.
- No skip link; no dark mode; session expiry used to sign out silently (now
  warned one minute ahead).

## What shipped in this cycle

- Inventory valuation, supplier payables, returns and notes, GST tax
  management, Banking & Treasury, and Year-end closing.
- **Phase A hardening**: idempotent lifecycle endpoints, stable client keys,
  real date defaults, retained earnings, HTTP security headers and rate
  limiting.
- **Phase B master data**: editable tenant profile, chart of accounts and
  customer/supplier/item/warehouse records with optimistic concurrency and a
  Settings workspace.
- **UI convergence**: URL tabs, lazy tab mounting, session warning, money
  formatting, keyboard access, complete validation messages and consistent
  numeric headers.

## Roadmap

| Phase | Scope | Status |
| --- | --- | --- |
| A | Correctness and hardening | Done |
| B | Master data + maintenance | Done (GST components deferred to C) |
| C | GST localization: components, place of supply, per-line rates, RCM, invoice print | Next |
| D | UI depth: pagers/search, drill-downs, CSV export, skeletons, dashboard | Partially done |
| E | Subledger breadth: multi-invoice payments, advances, payment reversal, credit limits, discounts | Planned |
| F | Finance breadth: multi-currency/FX, cost centers, recurring journals, fixed assets, budgets, real outbox consumers | Planned |

## Verification

Current gates on this machine: `pnpm lint`, `pnpm typecheck`, `pnpm test`
(API 79 tests across 10 files, web 12 tests across 4 files), `pnpm build` and
`pnpm audit --prod --audit-level=high` all pass. See
[verification](verification.md) for the full evidence list.
