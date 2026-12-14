# SEED GitHub review handover

**NOT APPROVED FOR DEPLOYMENT.** Updated for partner review on 15 December 2026.

| Git reference | Value |
| --- | --- |
| Existing repository | [jayendrabharti/retail_management_system](https://github.com/jayendrabharti/retail_management_system) |
| Verified base | `master` at `17a1b4fa89fcaa5ea6b6aa3e2d45eed4097ff62a` |
| Review branch | `feature/seed-complete-enhancements` |
| Existing enhancement commit | `511211313cce66735a4a35ff2ce00e83e055ce87` |
| Previous review starting point | `686212340d6a6dd44ac137157c061fa89c149f83` |
| Production-review corrections | `2dc17b56bea2553cddcdebd366d9307a489cbb29` |
| Previous readiness branch | `7a8637f464cd72794a6b50077d624bd196627151` |
| Current review tip | `git rev-parse feature/seed-complete-enhancements` |

After the branch is published, open the [GitHub comparison](https://github.com/jayendrabharti/retail_management_system/compare/master...feature%2Fseed-complete-enhancements?expand=1) and choose **Create draft pull request**. Use the title below and copy the description from **Overview** through **Reviewer checklist**.

Authenticate with a GitHub account that has repository write access. In PowerShell, run `git credential-manager github login --browser`. Publish with `git push -u origin feature/seed-complete-enhancements`. Publication is confirmed when `git ls-remote origin refs/heads/feature/seed-complete-enhancements` returns the local tip. For local review, run `git diff origin/master...feature/seed-complete-enhancements` and inspect `prisma/migrations/` and `prisma/schema.prisma`.

## Draft pull request title

SEED Retail Management System — Complete Enhancements and Team Handover

## Overview

The current handover includes the [team guide](TEAM_HANDOVER.md), [fresh QA results](QA_REPORT.md), and [downloadable documentation package](../handover/SEED_Team_Documentation_Package.zip).

This branch extends SEED with warehouse-specific access and fulfillment, document issuance, reporting, integration queues, a customer portal, and dedicated mobile workflows. It builds on the existing `master` history. This is a draft for code review. Hosted acceptance, pilot, and production approval are pending.

## Features added

| Area | Implementation and verification |
| --- | --- |
| 1. Warehouse restrictions | Local tests cover business membership, warehouse grants, transfers, stock reads and exports, and cross-business denial. |
| 2. Backorders | Local PostgreSQL tests cover shortages, partial receipts, FIFO allocation, cancellation, dispatch, and retry consistency. |
| 3. Dropshipment | Local tests cover mixed orders, supplier purchase and payable, isolated fulfillment, shortfalls, and warehouse reconciliation. Live supplier or carrier activity depends on the rollout. |
| 4. Packages and shipments | Local tests cover split packing, private slips, shipment, delivery corrections, and replay. Carrier and physical dispatch acceptance remain open. |
| 5. Templates | Local tests cover role-scoped templates, immutable issued documents, and reissue. Confirm approved customer layouts and printers in staging. |
| 6. Reporting tags | Local tests reconcile warehouse-scoped assignments, filtering, reporting, CSV totals, and return-credit reporting. |
| 7. Connections | Local tests cover tenant binding, credential encryption and rotation, authorization state, and revocation. Live OAuth and scopes require provider credentials. |
| 8. Webhooks | Local worker and receiver tests cover signatures, retry, pause, replay, redaction, and destination validation. Live HTTPS receivers and network policy need acceptance. |
| 9. Web tabs | Local tests cover approved origins, link and embed access, and revocation. Verify the framing and SSO behavior of each merchant site. |
| 10. Multichannel sales | Local tests cover order mapping, exact posting, duplicate import, inventory reconciliation, and retryable publication. Live synchronization is provider-specific. |
| 11. Marketplaces and shopping carts | The Shopify development-store adapter has local contract coverage. Store installation, inventory writes, and fulfillment need a real Shopify development store. WooCommerce and Amazon adapters remain unimplemented. |
| 12. EDI | Local fixtures cover mapping, acknowledgment, shipment, duplicate control, private payload access, and worker recovery. Partner transport, message standards, mapping, and certification are pending. |
| 13. Automation | Local tests cover event and scheduled rules, dry runs, dedupe, retry, Mailpit, and a signed webhook receiver. Hosted scheduling and delivery need acceptance. |
| 14. Custom functions | Local tests cover versioned finance formulas, precision, discounts, fees, and fee payment. Confirm business-approved formulas before use. |
| 15. Package geometry | Local tests cover visual plan inputs, fit and weight constraints, overrides, stale plans, and scoped access. Physical fit and load checks remain open. |
| 16. Customer portal | Local tests cover verified enrollment, account and invoice isolation, revocation, payment replay, and refunds with Stripe contract fixtures. Hosted email and Stripe sandbox settlement remain open. |
| 17. Mobile application | Local tests cover the staff PWA and native scoped device API, inventory lookup, replay, offline shell, and revocation. Android and iOS Hermes exports passed. Signed builds, installation, camera and external scanners, live push, and distribution remain open. |

## Technical changes

- Adds inventory, billing, analytics, and settings screens and routes. Staff warehouse work uses an installable web station and an Expo client. Customer accounts use a separate portal surface.
- Adds Prisma transactions and stable operation identifiers for warehouse and commercial writes. A PostgreSQL queue coordinates delivery, retry, and restart across integrations.
- The final review corrected legacy return approval. It now creates the missing warehouse inventory row for a tracked product, updates existing stock and records the receipt and actor in the same transaction, and avoids stock effects for untracked products. New requests validate quantities and amounts. Existing malformed quantities block approval without changing return status or stock.
- Earlier corrections made first-business provisioning atomic and verify the web startup database and role. The December 14–15 pass scoped payment terms and journal source records to the active business, serialized manual journal posts, and patched Nodemailer to 10.6.7. [Security audit](SECURITY_AUDIT_REPORT.md)
- GitHub Actions now exercises the database and provider fixture suites that run without the local Auth stack. Full local coverage includes the Auth, Mailpit and webhook receiver checks. [Test results](TEST_RESULTS.md)
- Setup guides now use portable checkout paths. The original checkout fingerprint, unrelated inherited reference notes, credentials, and test artifacts were kept local.

## Testing

- All 80 isolated cases across 13 suites passed. The connected workflow reconciles ten warehouse units received and shipped, a separate INR 60 supplier payable, one INR 1,150 receipt, a zero customer balance, and matching dashboard totals. Build, Chrome, Android and iOS bundle exports, and the 25-migration rehearsal passed. Live delivery and provider authentication require dedicated test accounts. [Commands and per-case results](TEST_RESULTS.md)

## Security improvements

- Business and warehouse grants are checked before scoped reads and writes. The workspace tests cover denied foreign IDs, privilege changes, private downloads, employee permissions, and scoped customer and native device access.
- Auth changes require provider confirmation. Integration credentials are scoped and encrypted, webhook requests are signed and validated, fixture endpoints are gated to isolated services, and sensitive file responses use private no-store caching.
- Checked the proposed branch history for credential patterns, values from local configuration, unwanted paths, and oversized additions. The review source excludes local environment files and build artifacts.

## Database changes

The feature adds 19 migrations after the six legacy migrations. They add warehouse and order tables, document snapshots, report tags, integration queues, portal payments, and native device state. The warehouse backfill preserves existing identifiers and flags discrepancies for reconciliation. The return and onboarding fixes use the current schema. Back up and rehearse restoration of PostgreSQL, Supabase Auth, Storage, and the integration keyring before any staging cutover. [Database integrity report](database-integrity-report.md)

## Remaining limitations

- Provide a dedicated hosted staging database and Supabase project, runtime and worker database roles, HTTPS origins, real mail, off-host backup and restore, monitoring, and representative load tests. Reconcile any opening stock and ledger discrepancies before a cutover.
- Complete Stripe sandbox settlement, refund and replay checks, the Shopify development-store handshake and writes, live webhook acceptance, and the EDI mapping and certification required for the rollout. WooCommerce and Amazon require separately implemented adapters and verified contracts.
- Complete physical-device installation, camera and external scanner checks, push delivery, and parcel fit validation. Perform a keyboard and assistive-technology pass for release workflows.
- Existing lint warnings, ESLint plugin peer ranges, and a `pg` warning about concurrent queries on one client remain. The workspace runner completed with zero test failures. [Known limitations](KNOWN_LIMITATIONS.md)

## Deployment notes

Keep the pull request draft while release gates remain open. Use `.env.deployment.example` with environment-specific secret injection. Verify the deployment database marker, TLS settings, role grants, and runtime configuration before startup. Host workers under supervision with alerts on queue age, retries, stopped workers, and readiness. Back up and pause stock writers, checkout, and outbound workers for the reviewed migration window. Resume workers individually after reconciliation. [Deployment guide](DEPLOYMENT_GUIDE.md)

## Reviewer checklist

- [ ] Confirm GitHub compares the feature branch with `master` and inspect the migration and permission diffs, including tenant checks on export and document endpoints.
- [ ] Start the isolated services, run the workspace regression and migration rehearsal, and compare observed results with the table above.
- [ ] Walk through owner and employee access, partial receiving, mixed dropship, package dispatch, document downloads, return stock reconciliation, and payment replay.
- [ ] Review credential redaction and rotation, integration-job idempotency, portal revocation, and device-session revocation.
- [ ] Record provider and device prerequisites for the agreed staging scope. Keep deployment blocked until hosted checks, recovery, and pilot sign-off are complete.

On GitHub, open **Files changed** and choose **Review changes** to comment, approve or request changes when repository permissions allow. Keep the PR in draft during the agreed review. Record the deployment decision independently.

## Local setup and startup

Use Node.js 22.19 or later in the 22 series, npm, PostgreSQL 17, and Docker for isolated Supabase and Mailpit. From the feature branch checkout, follow the local service startup guide to provision PostgreSQL on `127.0.0.1:55439`, Supabase on `127.0.0.1:55431`, and Mailpit on `127.0.0.1:55434`. Copy only placeholder values from `.env.example` and populate them with local service settings. The Windows setup scripts can create the private `.env` and load the isolated keys. Keep production endpoints and credentials out of this test setup. [Local service setup](feature-workspace.md#start-the-local-services)

After the isolated services and `.env` are ready, run these from the checkout root in PowerShell.

```powershell
npm.cmd ci
npx.cmd --no-install prisma generate
npm.cmd run db:verify
npm.cmd run db:migrate
npm.cmd run fixture:auth
node scripts/workspace-webhooks.cjs configure
$env:SEED_AUTOMATION_TEST_DELIVERY = '1'
npm.cmd run test:workspace
node scripts/readiness-migrations.cjs --backup
npm.cmd run lint
npm.cmd run build
npm.cmd run typecheck
npm.cmd start -- --hostname 127.0.0.1
```

In a second terminal, run `node scripts/readiness-http.cjs http://127.0.0.1:3000`. For development, replace the build and preview startup with `npm.cmd run dev:workspace`. From `mobile`, run `npm.cmd ci`, `npm.cmd run typecheck`, `npm.cmd run export:android`, and `npm.cmd run export:ios`. Review device configuration separately. [Manual acceptance](manual-acceptance-tests.md) · [Native setup](native-warehouse.md)

## Worker startup

Run `npm.cmd run worker:webhooks`, `npm.cmd run worker:channels`, and `npm.cmd run worker:automations` as separate processes for the workflows in scope. Run `npm.cmd run worker:edi` with `SEED_EDI_TEST_ENABLED=1` only against the local fixture mailbox. The optional `npm.cmd run worker:native-push` requires an Expo project ID and access token. The native test suite uses provider-shaped send and receipt responses. Verify the hosted startup prerequisites and approved destination for each enabled worker. [Worker configuration](DEPLOYMENT_GUIDE.md#6-start-only-the-agreed-workers-and-providers)

## Readiness decision

| Stage | Verdict |
| --- | --- |
| Code review | Ready for partner review from the local feature branch. GitHub review requires a verified push. |
| Staging | Pending dedicated environment setup and hosted acceptance. |
| Pilot | Blocked by staging acceptance, recovery rehearsal, merchant reconciliation, and provider and device checks in scope. |
| Production | **NOT APPROVED FOR DEPLOYMENT.** Requires pilot acceptance and operational sign-off. |
