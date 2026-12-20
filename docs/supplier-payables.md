# Supplier payables

In Procurement, open **Accounts payable → Unbilled receipts**. Select a goods receipt, verify the supplier, quantities and prices, then enter the supplier's invoice number and the posting date. Leaving the due date blank applies the supplier's payment terms in days. Each invoice covers the remaining quantities of one goods receipt after pre-invoice returns, so separate deliveries against a purchase order can be billed independently. Select an optional [tax code](tax-management.md) to debit 1300 for recoverable input tax and include it in the supplier balance. Split bills, combined bills and price variances are outside this workflow.

## Posting and reconciliation

| Event | Debit | Credit |
| --- | --- | --- |
| Valued warehouse receipt | 1200 Inventory | 2100 Goods received not invoiced |
| Invoice for warehouse lines | 2100 Goods received not invoiced | 2000 Accounts payable |
| Invoice for services or lines without a warehouse | 5100 Non-stock purchases | 2000 Accounts payable |
| Supplier payment | 2000 Accounts payable | Selected cash or bank asset |

The invoice copies net receipt quantities and original unit costs. See [returns and notes](returns-and-notes.md) for debit notes and supplier refunds. Each line is rounded to six decimal places in base currency. For example, a receipt with 8.50 of warehouse goods and 5.00 of other purchases creates one invoice journal debiting 2100 by 8.50 and 5100 by 5.00, and crediting 2000 by 13.50. It creates no additional stock movement.

The posting function follows the receipt's stored stock response to its original journal. A missing, reversed or mismatched credit to 2100 blocks a valued invoice. Retain the procurement receipt idempotency records. Review legacy receipts from before migration 009 separately. Standalone stock receipts do not have an invoice match in Procurement.

## Payments and aging

Choose **Pay** on an open invoice. Enter the amount, posting date, active cash or bank asset in the 1000–1099 range and an optional payment reference. This records an accounting transaction only. It does not initiate a bank transfer. Partial payments are supported. The invoice is locked while the outstanding amount is checked. Use **Reverse** on unpaid invoices without adjustments to reverse the journal and release the receipt for correction. Use the procurement action for corrections to keep the ledger and supplier history aligned.

The aging report uses the selected business date. It excludes later invoices, payments and debit notes, and keeps cancelled invoices visible until their reversal date. Amounts due today or later are current. Overdue buckets cover 1–30, 31–60, 61–90 and over 90 days. Reconcile the total to the net credit on 2000, allowing for any opening balances and manual journals.

## Deployment and API

Back up the database and apply migrations in order through 012. Check the standard account codes and types before posting. Migration 010 adds missing 5100 accounts and preserves existing mappings. Downgrading drops the AP tables but retains ledger entries. Use a backup for full data restoration.

Under `/api/v1/procurement`, use GET and POST on `/invoices` and `/supplier-payments`, GET on `/invoices/{id}`, POST on `/invoices/{id}/cancel`, and GET on `/ap-aging?asOf=YYYY-MM-DD`. Use `/goods-receipts?unbilled=yes` to find candidates. Lists support limit and offset. Invoice and payment creation require an Idempotency-Key. Reuse the same key and body when retrying. Administrators and accountants can post. Auditors can read.
