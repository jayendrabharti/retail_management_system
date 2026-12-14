# SEED database integrity

## 14–15 December 2026 reconciliation

- The new PostgreSQL 17 review container applied all 25 migrations on empty and populated synthetic legacy databases. Repeat deployment found zero pending migrations and the schema diff was empty. The upgrade preserved the 17 populated legacy tables. The restore reproduced 96 public tables, with row fingerprints matching the source.
- Legacy stock reconciled to 27 on hand, 7 reserved, 19 available, zero order reservations and five stock movements. The intentional one-unit discrepancy was preserved and flagged for reconciliation.
- The connected workflow verified ten warehouse units received and dispatched, with one INR 60.00 supplier payable independent of warehouse stock. The Stripe fixture recorded one INR 1,150.00 customer payment, closed the invoice balance and matched the dashboard. The new journal regression verified INR 8.14 and INR 3.07 posted concurrently, producing paired INR 11.21 balances.
- This pass used the existing Prisma schema and migration history. Hosted grants, backup restoration of Auth, Storage and the keyring, and reconciliation of actual merchant balances remain release gates. [Verification commands](TEST_RESULTS.md) · [Deployment checklist](PRE_DEPLOYMENT_CHECKLIST.md)

## 11 December 2026 reconciliation

- Recorded the pre-change isolated database state on PostgreSQL 17.6. All **25** successfully applied declarations matched the raw migration-file SHA-256 digests. There were zero pending migrations and one historical rolled-back attempt. No migration source changed in this pass.
- The existing local database encountered filesystem access errors during write tests. A fresh loopback cluster started at the expected port for all subsequent checks. The code used the guarded workspace URLs and a new data directory for this run. The migration rehearsal created separate empty, legacy and restore databases inside that cluster.
- The fresh and representative synthetic legacy databases applied all **25** migrations. Repeated deployments found zero pending migrations and schema diff found zero differences. Hashes matched across **17** populated legacy tables. The legacy fixture retained **27 on hand, 7 reserved, 19 available, zero order reservations, and five stock movements**. Its one deliberately inconsistent stock row was preserved and flagged. Backup restoration reproduced **96 public tables** including migration history and matched the source row fingerprints.
- New legacy sales and quotation conversions use the database's sale sequence for invoice numbers. Previously a per-business count could collide with the globally unique invoice number. An occupied historical number keeps its value. A new sale uses its own identifier as a suffix when needed.
- A request that explicitly sets a zero tax rate now keeps it even if the product has a default 5% tax. The regression verifies INR 100.00 on the sale, purchase, quotation and converted sale.
- The legacy payment regression verified exact cents and paired account postings. Competing **INR 104.99** sale receipts against **INR 105.00** allowed one posting and left **INR 0.01** due. A final penny closed the sale. Competing **INR 75.01** purchase payments posted once and left **INR 29.99** due. Across both documents the three postings changed cash by **INR 29.99**, receivables by **−INR 105.00**, and payables by **INR 75.01** under SEED's debit and credit convention. These are payment deltas. Legacy opening receivables and payables still need reconciliation against the merchant's books.

Run evidence is in `.workspace/step1-migration-restore.log` and `.workspace/step1-financial-final.log`. The isolated backfill audit on a database starting empty had zero audit rows. Use the populated legacy rehearsal to verify stock preservation.

## 5–6 December 2026 evidence

The isolated database is PostgreSQL 17.6 at `127.0.0.1:55439`. `npm.cmd run db:verify` verified the runtime and direct connections against the enhancement database marker. There were 25 successful applied migrations with matching source checksums at the checkpoint, plus a historical rolled-back attempt for the document templates migration. The rehearsal created separate synthetic databases. It did not modify historical transactions.

## Migration and restore

Run from the enhancement root after starting the isolated services.

```powershell
npm.cmd run db:verify
npx.cmd --no-install prisma validate
node scripts/readiness-migrations.cjs --backup
```

The 25 migrations applied to the empty and legacy fixture databases. Deploying again was a no-op and schema diff returned zero differences. Old-column hashes matched across 17 populated legacy tables. Reconciliation preserved **27 on hand, 7 reserved, 19 available, zero order-owned reservations, and five historical movements**. The fixture deliberately contains one inconsistent legacy availability row. The check preserved and flagged it.

The PostgreSQL 17 dump from the isolated migrated legacy database restored into a third marked database. The rehearsal compared tables and populated-row hashes and validated all 25 migrations again. It verified 96 public tables including migration history. Dump SHA and disposable target identity are in the generated `restore.json` associated with `.workspace/production-readiness/migration-restore.log`. Hosted Auth, Storage, roles, and keyring need their own restore verification.

On 6 December 2026, the resumed review separately verified the checksum of every applied migration against source and recorded one historical rolled-back attempt. A second fresh, legacy, and restore rehearsal passed. It again matched 17 populated legacy tables, preserved the flagged availability row, and verified all 96 public tables after restoration. The isolated warehouse audit reported 105 on hand, 24 reserved, 81 available, 21 movements, and zero inconsistent or cross-business rows in its legacy scope. See `.workspace/production-readiness/resume-migration-restore.log` and `.workspace/production-readiness/resume-checkpoint-rjUCKe/database.json`.

## Stock and financial reconciliation

`npm.cmd run test:customer-portal` exercises a new business with its initialized ledger, a new warehouse, staff grant, catalog product, supplier, replenishment order, customer, and a mixed sale. The first receipt supplies eight units. Demand is ten warehouse units and one supplier dropship unit. A partial receipt of two units fills the backorder once across concurrent requests. Concurrent dispatch records one ten-unit issue. The warehouse returns to **zero on hand and zero reserved**. Supplier dispatch posts **INR 60.00** payable and leaves stock unchanged. The published **INR 1,150.00** invoice receives one signed fixture payment. Replaying it leaves an invoice balance of **INR 0.00** and leaves the shipment **Shipped**.

The wider suites check legacy reservations, lot-level warehouse ownership, report totals, credit and fee behavior, asynchronous outcomes and idempotent operations. The dashboard now sums exact decimal sale, payment and balance fields for accessible warehouses. Those totals describe the selected period's sale records. Ledger profit, tax settlement, returns, and bank reconciliation use the underlying financial reports and records.
