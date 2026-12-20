# Inventory valuation

Migration 009 introduces perpetual moving weighted-average costing in the tenant's base currency. Each item and warehouse has its own quantity and carrying value. The Inventory tab shows the resulting average, stock value and signed movement values. A journal identifier on the entry links it to the general ledger.

| Movement | Debit | Credit | Amount |
| --- | --- | --- | --- |
| Stock receipt, including purchase order receipts | 1200 Inventory | 2100 Goods received not invoiced | Quantity × receipt unit cost |
| Stock issue, including sales shipments | 5000 Cost of goods sold | 1200 Inventory | Source carrying value × quantity issued ÷ quantity on hand |
| Warehouse transfer | None | None | Equal value leaves the source and enters the destination |
| Approved opening for pre-existing stock | 1200 Inventory | 3000 Retained earnings | Approved total carrying value |

Each priced receipt or issue creates one balanced journal in the stock transaction. The document, stock lines, balances, journal, audit events and outbox records commit together. Retrying the same request with its idempotency key returns the stored result. Zero-value movements keep their stock records without a journal. Service lines leave inventory unchanged. Sales invoices post revenue separately. Migration 010 clears the matched amount in 2100 when the [supplier invoice](supplier-payables.md) posts. Standalone inventory receipts have no purchase receipt to match and require separate reconciliation.

## Posting rules

- Enter the unit cost for receipts, including an explicit zero for free stock. Issues and transfers ignore any submitted cost. Enter quantities and money as decimal strings.
- Stock moves in posting order within an open period. Each affected warehouse rejects dates earlier than its last valued movement. Lines in a document apply in input order.
- Carrying value is authoritative. Round each movement to six decimals. The last issue consumes the entire balance, including any rounding difference. The displayed unit average can differ slightly from signed value divided by quantity.
- For example, receiving two units at 1 and one at 2 gives three units worth 4. Transferring one unit moves 1.333333. Issuing the remaining two consumes 2.666667.
- Reconcile account 1200 against the sum of stock values per tenant. Manual journals, reversals and other direct ledger postings do not change quantities or stock values. Avoid using inventory as a cash account or reversing a stock journal independently.

## Upgrade from migration 008

Back up the database and review mappings before rollout. Migration 009 adds missing accounts 1200, 2100 and 5000 for existing tenants. It preserves existing codes. Check that the accounts are active and have the expected classifications. Run the normal migration before using the updated API. Rollback removes costing fields and preserves posted journals and accounts. Restore a pre-upgrade backup for a complete data rollback.

Historical entries and prior audit evidence remain unchanged. Positive quantities from before migration have a pending value. Movements against each pending balance are blocked until it is opened. The opening is an owner-only database operation. Review the cutover date, approved values and equity offset with the accounting owner first. If existing manual journals already include inventory, reconcile them before recording an opening to avoid counting it twice.

List pending rows with the migration role.

```sql
SELECT tenant_id, item_id, warehouse_id, quantity
FROM inventory.stock_balances WHERE stock_value IS NULL;
```

For each row, set the following psql variables to the approved identifiers, open-period date and total base-currency value. Use an enabled tenant administrator as the actor. Choose a date at or after the last historical stock movement. The function locks the pending row and accepts only one opening. It returns the journal UUID or null for an explicit zero. Both cases produce audit and outbox events.

```sql
BEGIN;
SELECT set_config('app.tenant_id', :'tenant_id', true);
SELECT inventory.open_balance(
  :'tenant_id', :'admin_id', :'item_id', :'warehouse_id',
  :'opening_date', :'total_value'
);
COMMIT;
```

Verify that no pending balances remain and compare the general ledger and stock totals before resuming normal posting.
