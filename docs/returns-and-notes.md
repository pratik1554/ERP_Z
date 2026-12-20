# Returns and notes

Migration 011 adds **Returns & notes** to the ERP workspace. Each action applies to one line of a goods receipt or sales shipment. A supplier debit note reduces the amount owed to a supplier. A customer credit note reduces the amount a customer owes.

## Return goods

1. Select **Purchases** or **Sales**, then **Return goods**.
2. Match the party, source number, line description and invoice. Choose **Return**.
3. Enter the quantity, date and reason. Post in an open period, on or after the source, relevant payments, earlier adjustments and last stock movement.
4. Review the return and any linked note in the register. Use the invoice register to see adjusted amounts, the remaining balance and refunds due.

Before invoicing, a return reduces the quantity to bill. An entirely returned line drops out of the invoice. The order and original receipt or shipment retain their historical quantities. Returning goods does not reopen the order. Use a separate order for replacement goods.

After invoicing, a return automatically issues the corresponding note, capped at the remaining invoiced line value after earlier allowances. A fully credited line can still have a physical return without another note. Only warehouse lines affect stock. Service lines can receive financial notes only.

## Issue an allowance

For [taxed invoices](tax-management.md), enter note amounts before tax. Supplier debits credit 1300 and customer credits debit 2300 at the original rate. The note amount excludes tax, while the balance applied and any refund together include tax.

Select **Supplier debit note** or **Customer credit note** for a price or service adjustment without physical movement. Choose the invoiced line and enter the amount, date and reason. Each note reduces the open balance first. Any excess is recorded separately as a refund due. The screen records accounting entries only. It does not send funds, settle refund accounts or initiate a bank transaction. An invoice with linked adjustments cannot be cancelled.

## Ledger treatment

| Event | Debit | Credit |
| --- | --- | --- |
| Purchase return from a warehouse | 2100 at the eligible receipt value | 1200 at current moving-average cost |
| Supplier debit for that return | 2000 for open AP and 1150 for any additional supplier refund | 2100 |
| Standalone supplier allowance on warehouse goods | 2000 and any 1150 | 5200 Purchase price variance |
| Supplier debit for a non-stock line | 2000 and any 1150 | 5100 Non-stock purchases |
| Sales return to a warehouse | 1200 at original shipment cost | 5000 COGS |
| Customer credit | 4000 Revenue | 1100 for open AR and 2200 for any customer refund |

A warehouse purchase return balances any difference between the removed stock cost and eligible receipt value through 5200. A linked supplier debit clears the return's 2100 entry. Before invoicing, the return reduces the original 2100 accrual directly. Sales returns restore the original issue value proportionally, including the rounding remainder on the last unit. Stock amounts and invoice amounts can differ.

For example, a customer returns two fully paid items sold at 12.50 and originally issued at 5.50. Inventory increases by 11.00, COGS falls by 11.00, revenue falls by 25.00 and customer refunds payable increases by 25.00. AR stays at zero. Do not add the face amounts of returns and linked notes together for reporting.

## Deployment and API

Back up the database before applying migrations through 012. Verify accounts 1150, 2200 and 5200, which are added if absent. Existing account codes retain their configured classifications. Stock returns require the original valued stock posting and its receipt or shipment idempotency record. Review pre-valuation documents separately. A schema downgrade drops the register and leaves posted ledger entries in place. Restore the backup for a complete rollback.

Use GET `/api/v1/adjustments/sources?side=purchase&mode=return` or choose `sales` and `note` as needed. GET `/api/v1/adjustments?side=sales` lists posted documents. Both lists accept limit and offset. Auditors can read. Administrators and accountants can post.

POST `/api/v1/adjustments` with an Idempotency-Key. Supply the sourceLineId and invoiceId from the selected source, using null for an unbilled return. Choose purchase_return, sales_return, supplier_debit or customer_credit as kind. Include businessDate, reason and both quantity and amount. Use a positive decimal string for quantity on a return or amount on a standalone note. Set the unused field to null. Retry with the same key and body. Refresh the source if its invoice changed.
