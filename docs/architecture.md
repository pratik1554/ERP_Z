# ERP_Z architecture

ERP_Z is a modular monolith with a PostgreSQL-backed financial core. The API,
worker and web client are separate processes, but they share one database and
one contract-driven domain model.

## System shape

```mermaid
flowchart TB
  User[User] --> Web[React / Mantine web]
  Web -->|Bearer token + Idempotency-Key| API[NestJS / Fastify API]
  API --> Tx[Tenant transaction]
  Tx --> Context[set_config app.tenant_id]
  Context --> Functions[SECURITY DEFINER functions]
  Functions --> Journals[finance.post_journal]
  Functions --> Domain[Domain tables]
  Functions --> Audit[audit.append_event]
  Functions --> Outbox[events.outbox]
  Worker[Outbox worker] -->|claim batch| Outbox
  Worker -->|mark published| Outbox
```

## Repository layout

```text
apps/
  api/                 Nest composition root, OpenAPI generation, HTTP tests
  web/                 React/Mantine workspace and generated API client
  worker/              Transactional outbox worker
modules/
  platform/            Authentication, roles, audit, checkpoints, errors
  finance/             Journals, accounts, periods, statements
  inventory/           Warehouses, items, stock entries, valuation
  procurement/         Suppliers, orders, receipts, invoices, payments
  sales/               Customers, orders, shipments, invoices, receipts
packages/
  contracts/           Zod schemas and shared API types
  db/                  Pools, tenant transactions, migrations, seed
  kernel/              IDs, money helpers, request hashing, domain errors
  testing/             Embedded PostgreSQL and local desktop runtime
```

## Request lifecycle

1. The browser calls an OpenAPI-generated client method with a bearer token.
2. Nest guards resolve the authenticated user and tenant membership.
3. A service opens `withTenantTransaction`, which sets `app.tenant_id` for the
   transaction and applies lock/statement timeouts.
4. The service calls a domain function or performs an RLS-protected read.
5. Posting functions validate tenant context, role, business date, source state
   and idempotency key.
6. Financial effects are posted through `finance.post_journal`.
7. The same transaction appends the audit event and outbox event.
8. The idempotency response is stored and committed with the business write.
9. The worker later claims the outbox event and marks it published.

## Transaction boundaries

### Financial posting

`finance.post_journal` is the only path that writes journal headers and lines.
It enforces:

- tenant context and actor membership;
- currency equal to the tenant base currency;
- two to one hundred lines;
- exactly one of debit/credit per line;
- balanced debits and credits;
- an open fiscal period;
- gapless numbering per tenant, series and fiscal year;
- append-only journal storage;
- linked reversal semantics.

### Inventory

`inventory.post_stock_entry` locks the affected item/warehouse balances, applies
moving weighted-average valuation, posts the inventory journal and writes the
stock entry in the same transaction. The last depleted unit flushes the full
remaining value so quantity and value cannot drift.

### Procurement and sales

Purchase and sales orders are drafts until approved. Receipts and shipments can
be partial and are idempotent. Supplier invoices clear GRNI for valued stock and
post input tax separately. Sales invoices post receivables, revenue and output
tax. Returns and notes use the original source line and original invoice tax
snapshot.

### Year-end

`finance.year_preview` computes a deterministic closing proposal and readiness
issues. The preview is hashed into a version token. `finance.change_year`
rejects stale versions, posts the closing journal, hard-closes the final period
and stores the snapshot atomically. Reopening posts the exact mirror.

## Data isolation

Every tenant table has Row-Level Security enabled. Policies compare `tenant_id`
with the transaction-local `app.tenant_id` setting. The application role has
read grants only on permitted tables; writes go through `SECURITY DEFINER`
functions with a pinned `search_path` and explicit tenant checks.

Views that expose domain data use `security_invoker = true` so they do not
silently bypass RLS.

## Audit and outbox

Audit events are appended in the same transaction as the business change. Each
tenant/day stream is hash-chained, and checkpoints sign the canonical snapshot.
The outbox follows the same atomic pattern, allowing the worker to publish events
without a dual-write gap.

## Contracts and generated client

Zod schemas in `packages/contracts` are the single source of truth for request
and response validation. Nest Swagger generates OpenAPI 3.1, and
`openapi-typescript` generates the browser client during the web build.

## Deployment modes

- **Desktop:** one Windows user, loopback-only API and PostgreSQL, key-derived
  database passwords, supervised API/worker/database processes.
- **Development:** Docker or embedded PostgreSQL, development tokens restricted
  to non-production Node mode and seeded identities.
- **Production-shaped:** the same API and database contracts, with external
  identity, secret management, database provisioning, backups and monitoring.

## Design trade-offs

- A modular monolith keeps transactions and invariants simple at this size.
- Standard account codes are fixed in posting functions rather than mapped per
  tenant; configurable mappings remain a later sub-phase.
- The tax model is effective-dated and ledgered, but jurisdiction-specific
  components and filing integrations are not yet implemented.
- The worker consumes the outbox but does not yet deliver email/webhooks; it is
  the extension point for those integrations.
