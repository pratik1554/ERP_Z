# ERP_Z release and recovery guide

This change targets the local checkout at `12b55f0` and the reporting update based on `c578253`. Migrations 017–021 and the matching API and web bundles belong together. Keep the previous release and a verified pre-upgrade backup. All examples below assume the repository root.

## Before opening the updated desktop app

The Windows launcher calls migrations at startup. Build the backup utility before starting ERP. Keep the app stopped for the whole backup. Use fresh directories on access-controlled, encrypted storage. Replace the example paths and confirm the destination volume has enough free space.

```powershell
pnpm install --frozen-lockfile
pnpm build:packages
pnpm local:stop
pnpm local:backup E:\ERP-backups\before-021
pnpm local:restore E:\ERP-backups\before-021 E:\ERP-recovery\drill-021
```

The backup command copies the stopped local PostgreSQL 18 cluster and installation key from the current Windows user's ERP-Financial-Control directory. It rejects a running cluster, external tablespaces and existing destinations. It compares SHA-256 digests of the source and copied tree. Restore checks the manifest before copying to an empty, newly created directory. Neither command swaps the live installation. Treat a failed copy as unusable. Keep a separately protected copy of the digest and restrict access to the key. The checksum detects accidental corruption. It does not authenticate an archive against malicious changes.

For a recovery rehearsal, use a separate Windows account or isolated host with the same PostgreSQL distribution and the matching application release. Restore to a new `ERP-Financial-Control` directory under that account's local application data. Before starting the app, isolate outbound integrations and review pending outbox deliveries. Verify sign-in, audit checkpoints, trial balance, open invoices, inventory balances and the most recent expected journal. Record elapsed time and the newest recovered posting. Keep an encrypted off-site rotation, monitor missed backups, and repeat drills after changes. No scheduled task is installed by this patch.

For rollback, stop writes and preserve the failed installation for investigation. Restore the pre-upgrade copy on the matching previous release. Reconcile any later transactions before reopening. Avoid downgrading populated databases. Migration 019 rejects removal of recorded GST history. The offline tool only supports the Windows desktop edition. Hosted deployments need their own managed snapshot, WAL retention and independently tested point-in-time recovery.

## Release checks

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm audit --prod --audit-level=high
npm ci --prefix e2e --ignore-scripts
node e2e/smoke.mjs
```

The type check runs a production build. Chrome must be installed for the browser check. The test uses its own loopback API and temporary PostgreSQL database, creates 26 invoices, searches for the oldest one, renders an invoice PDF, settles the balance, checks a CSV download and verifies the auditor view. The Windows recovery test boots a disposable restored database and compares tenant data. These checks never require a live database.

Rehearse migrations on a restored staging copy. For a managed deployment use `pnpm migrate` with the staging migration connection configured, then verify reports and opening balances. Migration 018 checks the prior posting functions and aborts on unexpected definitions. Investigate schema drift before retrying. Confirm the approved hosting configuration, database roles, secret rotation, monitoring and recovery plan before any production rollout.

## Controls and workflows

- **Settings → Company profile.** Set the independent order approval threshold in base currency. A blank value preserves the prior workflow. Zero requires another authorized user to approve every sales and purchase order. The threshold is inclusive. Provision a second approver before enabling this feature.
- **Settings → Customers.** Set a nonnegative credit limit. Blank means unlimited. Zero prevents posting new positive invoices. The database locks the customer and checks outstanding posted invoices plus the proposed gross invoice. Sales orders and shipments are outside this calculation.
- **Sales.** Search each register by number. Invoice search also accepts the customer name or code. Use Outstanding only before recording a receipt. The shipment list identifies posted invoices independently of the current invoice page. Print / PDF opens a customer account copy with current contact data. This is unsuitable as a legally archived original.
- **Purchases.** Search supplier invoices by reference, number, name or code and filter for unpaid balances.
- **Sales import.** CSV and XLSX support up to 100 lines and 1 MB. Use columns `SKU,Description,Quantity,Unit price`. Leave SKU blank for service lines. Unknown SKUs fail before replacement. Confirm the draft and inspect the amounts before posting. CSV exports escape potential spreadsheet formulas.
- **Reports.** The overview shows revenue, expenses and net income. The CSV includes account detail. Administrators maintain dated rates for [multi-currency reporting](reporting-currencies.md). The income statement uses posting dates and the balance sheet uses its closing date. Both exports include rate history used in that run. There is no foreign-currency subledger, exchange revaluation or FX settlement.

## Tax scope

Select an effective default code and optionally override individual shipment or goods-receipt lines. The API accepts `lineTaxes` keyed by source line UUID, with tax code UUID values. The posting function resolves rates by tenant and invoice date, computes each line, groups the tax register by code and preserves source rates on adjustments. A header with overrides carries the label MIXED. Read the lines for rates.

For ordinary domestic INR goods, enable Indian GST and enter the verified two-digit supplier state and place of supply. For example, `"gst":{"supplier":"27","place":"29"}` assigns the register tax to IGST. Matching supported codes split it into CGST and SGST, with any six-decimal rounding remainder assigned to SGST. Original states carry through linked notes and reversals. Generic or historical rows without state data keep blank component fields. Control accounts 1300 and 2300 remain aggregated. Use the tax register CSV as a reconciliation worksheet and preserve leading zeroes when importing state codes. Export during a stable reporting period.

The user determines the legal place of supply. Check the [CBIC IGST Act, sections 7–10](https://cbic-gst.gov.in/hindi/IGST-bill-e.html) and applicable amendments with a qualified reviewer. Exclude special supplies, UTGST, SEZ, imports, exports, reverse charge, cess and cases requiring special rounding or input-credit treatment. Validate rates, registration details and document requirements before use. No statutory return is generated or submitted. IRN generation, signed QR codes, e-way bills and government credentials are outside this release.
