# Multi-currency management reports

Apply migration 021 and deploy the matching API and web builds together. Back up the stopped desktop installation before launching the new version. See the [recovery guide](release-controls.md). No rates are seeded. A company can continue reporting in its base currency without setting any rates.

## Set up a rate

1. In Reports, open **Exchange rates** as a tenant administrator.
2. Select the target currency and enter its units per one unit of the company currency. For example, a test rate of 0.0125 USD per INR converts 800 INR to 10 USD. Enter the effective date and a source that identifies the rate.
3. Save the rate. A later entry for the same date supersedes the previous one for new reports. The original entry stays in history. The application logs the change in the tenant audit stream.
4. Choose a reporting currency and run each statement for the desired dates. The screen lists the rates applied. Download each CSV to retain the amounts, rate IDs, effective dates, sources and recording times. Keep the export with the period records if you need the exact statement as issued.

Only administrators can record rates. Accountants and auditors can run reports and inspect history. Rates are entered manually and remain in effect until superseded. Review stale rates before relying on a report. No external feed or automatic inversion is used.

## Calculation policy

- **Profit and loss** converts income and expense movements using the latest rate effective on or before each posting date. Reversals use their own posting dates. A sale and a later reversal can therefore have a nonzero translated net value. Year-end closing entries and their reversals remain excluded.
- **Balance sheet** translates all cumulative balances, including current earnings, at the latest rate effective on or before the statement date. The closing-rate earnings figure can differ from income translated on each posting date. The report does not create a balancing journal.
- **Precision** remains exact through aggregation. Six-decimal ledger values multiplied by rates with up to eight decimal places can produce fourteen fractional digits. Import CSV amount columns as text when full precision matters.
- **Missing rates** block the affected statement and identify the uncovered date. A future quote never fills an earlier gap. Choose the base currency to read the original figures.
- **Scope** is management reporting. Journal entry, receivables, payables, settlement, revaluation, statutory translation and FX gain or loss recognition remain outside this reporting feature.

## API

Use the existing authenticated API under `/api/v1`. GET `/reports/rates` returns the tenant's base currency and rate history. POST to the same route with a new `Idempotency-Key` for each distinct change.

```json
{"currency":"USD","effectiveFrom":"2026-01-01","rate":"0.0125","source":"Example treasury schedule"}
```

Request `/reports/profit-and-loss?from=2026-01-01&to=2026-12-31&currency=USD` or `/reports/balance-sheet?asOf=2026-12-31&currency=USD`. Omit currency for the base ledger. The response includes currency, baseCurrency, rateMethod, rates, account detail and totals. After rates have been saved, migration 021 refuses a downgrade that would discard history.
