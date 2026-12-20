# Master data and maintenance

Migration `016_master_data.ts` adds editable master data with audited,
optimistic-concurrency writes. Reads stay in their existing modules; every write
goes through a `SECURITY DEFINER` function that checks tenant context and role,
locks the row, verifies the expected version, records an audit event and an
outbox event, and returns the updated JSON.

## Editable records

| Record | Endpoint | Roles |
| --- | --- | --- |
| Tenant legal profile | `GET/PATCH /api/v1/tenant` | read: all; write: administrator |
| Chart of accounts | `GET/POST /accounts`, `PATCH /accounts/:id` | read: all; write: administrator |
| Customers | `PATCH /sales/customers/:id` | administrator, accountant |
| Suppliers | `PATCH /procurement/suppliers/:id` | administrator, accountant |
| Items | `PATCH /inventory/items/:id` | administrator, accountant |
| Warehouses | `PATCH /inventory/warehouses/:id` | administrator, accountant |

Every update request carries `expectedVersion` from the record you loaded. A
stale version returns `409 MASTER_VERSION_CONFLICT` instead of overwriting a
concurrent change. Update responses include the new `version`.

## New fields

- Tenant: legal name, tax ID (GSTIN), email, phone, address, city, state,
  postal code, country.
- Customers: tax ID, phone, billing address, state/country (for place of
  supply), credit limit.
- Suppliers: tax ID, phone, address, state/country.
- Items: description, category, HSN/SAC, barcode, reorder level, default tax
  code.
- Warehouses: address, city, state, postal code, country, phone.
- Accounts: description.

These feed invoice printing, tax determination and reporting. Standard posting
account codes (1100, 2000, 4000, 5000, 1200, 2100, 1300, 2300, 3000, 3100) remain
fixed; remapping them to a configurable table is a later sub-phase because it
rewrites the committed posting functions.

## UI

**Settings & master data** (Administration) can edit the company profile, add or
rename accounts, and edit customer, supplier, item and warehouse records. The
same optimistic-concurrency and role rules apply; auditors see read-only views.
