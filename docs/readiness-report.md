# SEED enhancement readiness report

The [production-readiness review](production-readiness-report.md) supersedes this earlier round of evidence for the current enhancement build. The new [feature matrix](feature-completion-matrix.md) lists the current local and external status for all 17 features.

**Review date: 5 December 2026.** The enhancement is ready for continued testing on the isolated workstation. The [security hardening report](security-hardening.md) updates the dependency and access-control evidence. Live integration acceptance, native device testing, operational rehearsals, and any required PDF scope remain release gates. The [local usage and recovery guide](readiness-guide.md) contains the startup commands, user walkthrough, manual acceptance checklist, and backup and cutover procedure.

The coverage table follows the 17 feature entries in the two-page **SEED features to be added.pdf**. Its SHA-256 is `bba1ee08489bc82f803c1bcf6a5e696e543cafa2e1c188396de7a47813b1d19a`. The table describes the implemented SEED workflows and the broader reference-product scope still open.

The patched build is suitable for restricted staging with synthetic fixtures and dedicated test credentials once the staging configuration is in place. The final web and mobile npm audits reported zero findings. Refer to the [security regression evidence](security-hardening.md#executed-checks) and [remaining release verification](security-hardening.md#remaining-release-verification).

## Fixes from this review

- Mixed, channel and EDI imports now record one warehouse order-confirmation event in the shared order transaction. Retries return the existing effect, and historical orders are left as recorded.
- Anonymous requests for protected CSVs, PDFs, slips, EDI raw messages, channel export files, and external frames now receive an explicit 401 with private no-store caching. Before the fix, middleware returned the public sign-in message with HTTP 200 and a shared cache lifetime. The handlers still enforce business, warehouse and customer scope on authenticated requests.

## Coverage of the 17 PDF features

| # | PDF feature | Implemented behaviour | Test evidence | Incomplete work or external verification |
| --- | --- | --- | --- | --- |
| 1 | Warehouse Restrictions | Business membership, warehouse grants for View, Receive, Pack and Transfer, default-warehouse legacy scoping, scoped search and exports. | `npm.cmd test` cases for permissions, reports, transfers and foreign warehouses. Staff PWA and native direct requests exercised denied grants. | Rehearse the role and warehouse matrix with representative staging users. Quantities flagged during a real cutover need owner review. |
| 2 | Multichannel sales | SKU and location mappings, preview, recoverable inbox, deduplication, source revisions, allocations, buffered stock and shipment exports. | `npm.cmd run test:channels` 6/6, including concurrent imports, delayed revisions, cancellation and permission changes. | Fixture exports are local. Live cross-channel stock sync requires each adapter's sandbox acceptance. |
| 3 | Packages | Picked drafts, packing slips and revisions, shipment and partial delivery, issue and correction history, private tracking lookup. | Core package spec, PWA and native scenarios, and the integrated receipt-to-payment test. | Carrier status is recorded by staff or a supported connector. No generic carrier or label-purchase integration is verified. |
| 4 | Packages geometry | Verified measurements, per-warehouse carton settings, bounded 3D fit estimates, validated placement and manual override history. | `npm.cmd run test:packing-plans` 5/5 for fit, permissions, invalid layouts and stale revisions. | Validate physical fit and load stability with real items and cartons. The solver searches a bounded set of rectangular layouts. |
| 5 | Dropshipment | Mixed sales, supplier POs, confirmation and shipment references, partial delivery and short shipment. Supplier dispatch updates payable without moving warehouse stock. | Core mixed-order scenario and the integrated portal payment test. | Supplier events are recorded in SEED. A live supplier transport or carrier requires its own integration and acceptance. |
| 6 | Backorders | FIFO reservations, preview and posting of replenishment receipts, partial dispatch, cancellation, release and audited overrides. | Core receipt and FIFO concurrency scenarios, plus the integrated mixed-order receipt. | Run a staging replenishment reconciliation with representative stock, historic reservations and concurrent staff. |
| 7 | Marketplaces and shopping carts | Shopify development-store adapter. Shared fixture channel for order and stock behavior. | `npm.cmd run test:shopify` 4/4 with intercepted GraphQL and `npm.cmd run test:channels` 6/6 with local import/export. | Shopify requires same-organization development-store installation and live sandbox checks. Amazon and WooCommerce are separate missing adapters. See the connector table. |
| 8 | EDI | Versioned fixture messages, mappings, outgoing previews, a durable local mailbox, acknowledgments, retry and raw file controls. | `npm.cmd run test:edi` 6/6, including two worker processes, rollback, late acknowledgments and foreign downloads. | Partner message specification, transport and credentials are required for X12, EDIFACT or another live protocol, followed by partner certification. |
| 9 | Templates | Admin-managed templates and defaults, immutable document issues and replacements, print views and private PDF downloads. | Core document spec, legacy source migration hashes and the customer portal browser walkthrough. | Confirm layout, printing and tax wording with the intended merchants. Server PDF output requires working Chrome or Chromium. |
| 10 | Reporting tags | Typed values, assignment history, filters on supported scoped reports and authorized CSV exports. | Core tagging spec for multi-value counting, history, permissions and exports. | The PDF's wider reporting examples are a reference. Confirm each needed report, dimension and credit workflow in staging. |
| 11 | Automation | Versioned rules, dry runs, stock and order events, timezone-aware overdue schedules, action history, notifications, mail and callbacks. | `SEED_AUTOMATION_TEST_DELIVERY=1 npm run test:automations` 6/6 with local Mailpit and a signed receiver. Tested revoked operators, retries and schedule boundaries. | Rehearse operational calendars, monitoring, real mail and approved destinations in an isolated staging environment. |
| 12 | Connections | Business-scoped registry, encrypted credential storage, verified flow, refresh and revocation for supported adapters. | Core connection scope/rotation spec and Shopify contract tests. | Fixture authorization and developer-store support cover the implemented adapters. General-purpose user-defined connectors require provider-specific work. |
| 13 | Web Tabs | Approved link or sandboxed embed, role and warehouse audience rules, origin checks and external fallback. | `npm.cmd run test:external-tabs` 4/4 including moves, disabled links, direct access and redirects. | Verify each external site's framing policy, SSO, browser compatibility and destination approval. |
| 14 | Customer portal | Verified email invitations, party-scoped orders and shipments, published invoices, private files, profiles, and Stripe Checkout and refund reconciliation. | `npm.cmd run test:customer-portal` 6/6. Local Supabase/Mailpit and browser checks are recorded below. | Live Stripe sandbox settlement and refund replay need a test merchant and webhook keys. Current scope is one configured merchant with limited payment methods. Payouts, fees and disputes are outside this implementation. |
| 15 | Mobile apps | Installable Warehouse PWA and separate Expo Android and iOS clients. Shared warehouse APIs and device revocation. | Staff PWA 4/4, native API 5/5, and both Hermes bundle exports. The mobile matrix lists platform-specific coverage. | Physical PWA install, camera and scanners, native development binaries, and live notification delivery need platform targets. |
| 16 | Custom functions | Versioned typed discount and overdue-fee formulas with scope and previews. Fees and their receipts are posted independently. | `npm.cmd run test:formulas` 5/5 for decimal rounding, scope, precedence, retry and scheduled fees. | Arbitrary script execution is outside the implemented scope. Validate the business formulas and accounting policy with the intended merchant. |
| 17 | Webhooks | Signed warehouse events, event filters, delays, durable retries, replay, pause and local failure mail. The shared commercial flow now records confirmation for mixed, channel and EDI warehouse orders. | `npm.cmd run test:webhooks` 5/5, the automation delivery run, and one confirmation event per replayed commercial import. | Verify receiver certificate, signing, deduplication and incident procedures against each approved staging destination. |

### Marketplace and mobile surfaces

| Surface | Evidence | Next acceptance gate |
| --- | --- | --- |
| Generic channel fixture | Real PostgreSQL, commerce and allocation services, repeatable fixture imports and downstream export snapshots. | Bind any additional channel to a verified provider adapter. |
| Shopify | Actual adapter exercised with provider-shaped responses. Covered order polling, exact source amounts, available-stock writes and lost fulfillment replies. | Provision the same-organization Shopify development store, install the app, bind the store and verify live test order, stock, fulfillment and tracking. |
| Amazon | No adapter in the enhancement checkout. | Agree on the Amazon scope and implement and certify an SP-API sandbox integration if it remains required. |
| WooCommerce | No adapter in the enhancement checkout. | If required, provision a disposable shop and implement authentication, mapping, imports and stock and shipment updates. |
| PWA | Four server and service-worker checks in this review. The prior task's Chrome 390-pixel workflow verified manifest, keyboard-style code entry, lost-request recovery and offline fallback. | Install on supported Android and iOS browsers and verify a physical camera and keyboard-wedge scanner. |
| Expo Android | Native API shared coverage, mobile typecheck and successful Hermes bundle export during this review. Prior native build attempt stopped for missing SDK and ADB. | Install Android SDK and Platform-Tools, run a development build on an emulator, then test camera and FCM push on a physical device. |
| Expo iOS | Native API shared coverage, mobile typecheck and successful Hermes bundle export during this review. The Windows workstation cannot compile the iOS binary. | Run a development build on macOS with Xcode, then test a signed physical iPhone with camera and APNs credentials. |

## Reconciliation and failure coverage

| Check | Observed result |
| --- | --- |
| Empty database | All 25 migrations applied on a new, marked database. A second deploy was a no-op. Prisma reported no schema difference. |
| Pre-warehouse legacy upgrade | Applied the six original migrations, inserted synthetic legacy records in 17 tables, then applied the enhancement chain. Old-column row hashes matched for identifiers, sales, purchases, quotations, stock, movement history, accounts, and ledger entries. Totals stayed at **27 on hand / 7 reserved / 19 available**, with five historical movements and zero order-owned reservations. The fixture's one pre-existing discrepancy was preserved and flagged. |
| Existing enhancement backfill audit | Twelve stock rows, **105 on hand / 24 reserved / 81 available**, and 21 movements at the recorded backfill. Zero inconsistent or cross-business rows in that historical audit snapshot. |
| Backup and restore | PostgreSQL 17 `pg_dump` and `pg_restore` copied the migrated synthetic legacy database into a third disposable database. All 96 public table counts and row fingerprints matched. Auth, Storage, role grants and provider credentials need their own restore rehearsal. |
| Connected workflow | One mixed sale reserved **8 of 10** warehouse units. Concurrent replay of a **2-unit** receipt resulted in one IN movement and completed allocation. Concurrent dispatch resulted in one OUT movement for **10**. Final on-hand and reserved were **2**, including the existing non-order reserve, with **0** order-owned reserve. A one-unit dropship posted **INR 60.00** supplier payable without a stock movement. A published **INR 1,150.00** invoice received one simulated Stripe receipt after concurrent replay. The customer balance reached **0.00** and the package stayed **Shipped**. |
| Authorization | Tested business denial, revoked warehouse grants, search filtering, warehouse reports and CSV, scoped package and EDI files, cross-customer invoice and shipment denial, and expired/revoked native credentials. Job handlers rechecked scoped permissions after operator or device changes. |
| Retries, delays and restart | Covered competing stock writes, duplicate sale, payment, receipt and dispatch, delayed channel revisions, abandoned webhook leases, retryable delivery, denied retries, EDI worker-process reruns, and asynchronous payment success and failure. The local signed receiver kept one event record across retries. |

## Verification commands and evidence

Commands ran from the enhancement root unless a row specifies `mobile/`. Logs and generated verification files are in the ignored `.workspace/readiness` directory. The original repository and its environment were read for comparison only.

| Command | Status | Result |
| --- | --- | --- |
| `npm.cmd run db:verify`, `npm.cmd run warehouse:audit` | PASSED | Both URLs matched the local enhancement marker and the historical warehouse backfill audit completed. |
| `npx.cmd --no-install prisma validate`, `npm.cmd run lint`, `npm.cmd run build`, `npm.cmd run typecheck` | PASSED | Prisma validation, lint, production build and typecheck exited 0. Existing `/dashboard` and `/businesses` dynamic-render logging also appears in the prior build. Both routes still build as dynamic. |
| `node scripts/readiness-migrations.cjs` | PASSED | `seed_readiness_empty_03e2cf70e1` and `seed_readiness_legacy_9bbaaad2ac`. See `migrations.log` and the generated `.workspace/readiness-migrations-*/reconciliation.json`. |
| `node .workspace/readiness/verify-backup.cjs` | PASSED | Restored the synthetic legacy backup into `seed_readiness_restore_e3cfddfd59`. See `backup.log`. |
| `npm.cmd test` | PASSED | 12/12. |
| `npm.cmd run test:provider`, `npm.cmd run test:webhooks`, `npm.cmd run test:external-tabs` | PASSED | 1/1 local Supabase Auth and Storage, 5/5 webhook, 4/4 external tabs. |
| `npm.cmd run test:channels`, `npm.cmd run test:shopify`, `npm.cmd run test:edi` | PASSED | 6/6 fixture channel, 4/4 intercepted Shopify, 6/6 EDI fixture. |
| `$env:SEED_AUTOMATION_TEST_DELIVERY='1'; npm.cmd run test:automations` | PASSED | 6/6, including the Mailpit and signed receiver case skipped by the default run. |
| `npm.cmd run test:formulas`, `npm.cmd run test:packing-plans`, `npm.cmd run test:customer-portal` | PASSED | 5/5 formulas, 5/5 geometry, 6/6 portal and connected flow. |
| `npm.cmd run test:staff-mobile`, `npm.cmd run test:native` | PASSED | 4/4 PWA and 5/5 native API. |
| `node .workspace/customer-portal-browser-smoke.cjs` | FAILED, then PASSED | The first run hit PDF HTTP 503 from the restricted Next process. The built app with a runnable Chrome process passed staff issue and publication, Mailpit enrollment, private PDF bytes, foreign PDF 404, profile update, staff denial and revocation. See both portal browser logs. |
| `node scripts/readiness-http.cjs` | PASSED | 12 checks on the final localhost build. Login, PWA and portal loaded. Anonymous private downloads and frames returned 401, portal invoice returned 404, and all denials used private no-store headers. |
| In `mobile/`, `npm.cmd run typecheck`, `npm.cmd run export:android -- --output-dir ../.workspace/readiness/android`, `npm.cmd run export:ios -- --output-dir ../.workspace/readiness/ios` | PASSED | Both platform exports used the installed Hermes compiler. |
| `node scripts/workspace-baseline.cjs verify` | FAILED | 187/188 original source hashes match. The pre-existing `prisma/client.ts` edit accounts for Git status, unstaged, and hash drift. |
| `node scripts/workspace-baseline.cjs fingerprint` before and after | PASSED | The full original snapshot fingerprint stayed `ca14e348b8f9277865cf871de2d2d4c6e21ebac055286b90e1d8a2de53bea3d1`. |
| Live Shopify, Stripe, partner EDI, FCM/APNs, and physical Android/iOS targets | BLOCKED | Dedicated provider credentials, partner transport specifications, or physical devices/build tools are required. |
| Hosted CI, load test, full Auth/Storage restoration and production cutover | NOT RUN | Local verification only. |

The 13 application suites contain 69 passing scenarios in total using the connected portal suite and the enabled automation delivery case. The final build is running on `127.0.0.1:3000` with the isolated services.

## Release gates

- **Framework support window.** The app uses patched Next.js `15.5.29`. Maintenance security releases for Next.js 15 are scheduled through 31 January 2027. Track a supported upgrade before that date. [Next.js support policy](https://nextjs.org/support-policy)
- **External acceptance.** Complete the provider and device steps in the coverage tables. Name an owner for each integration and verify identity, money, retry and reconciliation behavior in that provider's sandbox.
- **Operational rehearsal.** Rehearse an environment close to production, including backup and restore for PostgreSQL, Auth, Storage and keys, worker supervision, queue recovery, and future cutover and rollback ownership. Record the current stock and balances before any new migration.
- **Scope.** Decide which missing marketplace adapters, EDI protocols and broader reference-product workflows are release requirements. Include their acceptance criteria and test accounts before choosing a release date.
