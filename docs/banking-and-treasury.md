# Banking & Treasury

Open **Finance → Banking & Treasury** and select the account shown on the bank statement. The top balance includes all ledger postings, while reconciliation uses the statement cutoff. This module records accounting entries in the tenant's base currency. It has no bank connection and sends no payment instructions.

## Set up and post

Administrators can add active asset accounts using unused codes 1000–1099. Use one code per bank account or cash ledger. Use a descriptive name without full banking credentials. Account 1000 is the seeded cash ledger. Migration 013 adds 1010 Operating bank, 4100 Bank interest income and 5300 Bank charges when absent. Verify the existing names and classifications before use.

Administrators and accountants can import and reconcile statements and record transfers. Auditors have read-only access. Supplier payments and customer receipts recorded against these accounts already appear in the ledger.

| Action | Debit | Credit |
| --- | --- | --- |
| Record transfer | Destination cash or bank | Selected source |
| Post fee on a negative row | 5300 | Selected account |
| Post interest on a positive row | Selected account | 4100 |
| Match an existing entry | No new posting | No new posting |

Use a unique transfer reference. Each side of the journal can appear on a different bank statement. Use the original cheque or transaction reference when entering supplier payments and customer receipts. Filter outstanding ledger lines by reference to track uncleared cheques. Fees and interest post on the statement row date. Posting requires an open fiscal period. Review existing entries first. A posted fee or interest cannot be undone by unlinking a match.

## Import and reconcile

1. Select **Import statement**. Enter inclusive dates, opening balance and closing balance. Choose a UTF-8 comma-separated file or an Excel .xlsx workbook with the first sheet in this layout. Use up to 1,000 rows and 2 MB per statement. Use up to six decimal places, no currency signs or thousands separators, and text references to preserve leading zeros.

   ```csv
   Date,Reference,Amount
   2026-12-10,Service fee,-12.50
   2026-12-11,Interest,15.00
   ```

2. Deposits are positive and withdrawals are negative. The example takes an opening balance of 0 to 2.50. The browser previews the rows locally. Only the normalized fields go to the ERP on submission. An import must balance and all dates must be within the statement period.
3. Start with an agreed opening balance equal to the ledger before the first start date. Earlier movements are treated as already cleared. Include earlier periods if cheques were still outstanding. Subsequent statements start the day after the previous cutoff and use its closing balance. Only one draft may exist for an account.
4. Automatic matching links a row only when both sides have a single candidate with the same account, date and signed amount. A known ledger reference must agree after trimming and case folding. Review the matches. Choose **Undo match** to correct an automatic or manual link in a draft. To replace an erroneous draft, undo all links before discarding it.
5. Use **Match** for a different clearing date or ambiguous reference. Choose one unused ledger line with the same signed amount through the cutoff. Split or combined matches are outside this version. Record missing payments and receipts in their source modules. Only use **Post fee** or **Post interest** for actual bank charges and interest income.
6. The adjusted balance equals the closing statement balance plus signed outstanding ledger entries. The difference is the book balance at cutoff less this adjusted balance. Finalize when every row is linked and the difference is zero. Unmatched ledger lines carry forward. Statement history preserves the finalized snapshot. Finalizing does not close an accounting period. Review any backdated adjustments separately.

## Deployment and API

Back up the stopped desktop installation and apply migrations through 013 with matching API and web builds. The desktop launcher runs pending migrations at startup. Downgrade refuses to remove recorded statements or treasury postings. Existing chart accounts are retained.

- `GET /api/v1/treasury` accepts optional accountId, statementId and ledger offset. It returns account balances, 50 ledger lines per page, statement history and the selected reconciliation.
- `POST /api/v1/treasury` accepts a command object with kind account, transfer, import, auto, match, unmatch, fee, interest, finalize or discard. Consult the generated OpenAPI schemas for the fields. Use a new Idempotency-Key for each operation. Retry a timed-out request with the same key and body.
- The database validates the tenant and role and serializes treasury actions within a tenant. Journal posting, matching, audit, outbox and idempotency records commit together.
