# Tax management

Back up the target database, apply migrations in order through 021 with `pnpm migrate` and deploy the matching API and web builds together. Verify account 1300 (input tax, asset) and 2300 (output tax, liability). Existing invoices retain their original totals with zero tax. Downgrade removes schedules and is blocked once the tax ledger contains entries. Use the backup for a complete rollback.

## Set up rates

1. As an administrator, open **Taxes**. Create a code and name, enter the percentage and choose the first effective date. Leave the end date blank for an open schedule. No rates are preconfigured.
2. To change a rate, select the existing code and schedule a new period. Dates are inclusive. Superseding an open period closes it the day before the new rate starts. Overlaps and changes that invalidate posted transactions are rejected.
3. Select the code on a sales or supplier invoice. The posting date determines the rate. Review the subtotal, tax and gross amount before posting. A zero-rated code records activity in the tax register. Leaving the code blank skips the register.

## Postings and review

Prices exclude tax. A default rate applies to the invoice. A line can override it by source line ID. See [release controls](release-controls.md) for GST scope and examples. The system rounds each line's tax to six decimal places before summing. Rates range from 0 to 100 percent with up to four decimal places. The model assumes fully recoverable purchase tax.

- Sales invoices debit receivables for the gross amount and credit revenue and 2300 separately.
- Supplier invoices credit payables for the gross amount. The net purchase clears 2100 for warehouse receipts or debits 5100 for other purchases. Input tax debits 1300.
- Linked notes reverse tax proportionally using the original invoice, including the remaining rounding difference on a final adjustment. Payments and refunds use gross balances. Cancelling a sales or supplier invoice posts a reversal on the cancellation date.

In **Taxes**, choose a date range to compare input and output tax with the general ledger activity for 1300 and 2300. The net figure is output less input. Review differences against journal entries for the same dates, including manual postings. The report does not submit filings or calculate jurisdiction-specific obligations.

## API

- `GET /api/v1/taxes/rates` lists schedules for the tenant.
- `POST /api/v1/taxes/rates` requires administrator access and an Idempotency-Key. Supply taxCodeId (null for a new code), code and name (both null for an existing code), rate as a decimal string, effectiveFrom, effectiveTo (nullable) and supersede (boolean). Dates use YYYY-MM-DD.
- Invoice requests accept an optional taxCodeId. The server resolves the rate and calculates tax.
- `GET /api/v1/taxes/report?from=2026-12-01&to=2026-12-31&limit=25&offset=0` returns period totals and a page of ledger entries.
