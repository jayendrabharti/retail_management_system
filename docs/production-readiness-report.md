# SEED production-readiness review

## 14–15 December 2026 follow-up

The local review branch is ready for code review. **NOT APPROVED FOR DEPLOYMENT.** The current pass scoped payment terms and journal sources, serialized manual postings, upgraded Nodemailer to 10.6.7, and broadened the fixture tests in CI. All 80 isolated cases passed, along with the production build, browser checks, mobile exports and migration restore rehearsal. Hosted staging remains unverified. Pilot and production depend on hosted recovery, opening balances, and the provider and device checks in the rollout scope. [Test results](TEST_RESULTS.md) · [Review handover](GITHUB_REVIEW_HANDOVER.md) · [Release gates](PRE_DEPLOYMENT_CHECKLIST.md)

## 13 December 2026 production branch review

The review corrected first-business provisioning, upgraded Nodemailer to the maintainer's patched release, and added web runtime database identity checks. All 78 isolated cases passed. The current feature, deployment, and handover documents record the verified scope and the remaining rollout gates. **NOT APPROVED FOR DEPLOYMENT.** [Test results](TEST_RESULTS.md) · [Review handover](GITHUB_REVIEW_HANDOVER.md) · [Release gates](PRE_DEPLOYMENT_CHECKLIST.md)

## 11 December 2026 Step 1

| Release stage | Decision |
| --- | --- |
| Partner code review | Ready. Review the local enhancement source and the evidence in this report. |
| Restricted staging | Ready for staging setup with synthetic data, a dedicated database, and a dedicated Supabase project. Hosted deployment and staging acceptance remain open. |
| Controlled pilot | Blocked on staging acceptance, recovery rehearsal, and the providers and devices in pilot scope. Merchant opening balances also require reconciliation if legacy records are imported. |
| Production | Blocked on hosted access and recovery checks, pilot sign-off, and successful external acceptance for all enabled integrations. |

| Confirmed issue | Change |
| --- | --- |
| Legacy warehouse view permission allowed staff to post payments. Concurrent payments could overwrite a document balance while both ledger rows survived. A sale could complete with one cent still due. | `actions/sales.ts`, `actions/purchases.ts`, and `lib/commercial-money.ts` now require business administration, serialize writes with the business lock, validate two-decimal amounts, and update document and ledger balances in one transaction. |
| Two businesses' first legacy sale or quotation conversion could attempt the same globally unique invoice number. Explicit zero tax on legacy sales, purchases and quotations could fall back to the product tax rate. | `actions/sales.ts`, `actions/purchases.ts`, `actions/quotations.ts`, and `lib/commercial-order.ts` keep historical numbers, assign new invoice numbers from the database sale sequence, and honor explicit zero rates in document and line calculations. |
| PostgreSQL reported overlapping commands on a single transactional client. | `lib/channels/inbox.ts`, `lib/channels/publications.ts`, and `lib/dashboard-data.ts` sequence the identified reads. Other calls still emit the driver warning. |
| The old readiness probe could accept a legacy-only schema because the business table already existed. | `app/api/health/ready/route.ts` checks the warehouse, queue and payment tables as well. `scripts/readiness-http.cjs` verifies the expected 503 when the schema is incomplete. |
| The native OTP regression depended on pre-seeded application rows. | `tests/workspace-native.test.cjs` now seeds the guarded local Auth identities and fixture rows through `scripts/workspace-fixtures.cjs`. The OTP scenario uses a fresh synthetic business. |

The verified source checkpoint is `.workspace/step1-checkpoint-tpgj3xre/source.zip` with SHA-256 `aa0d7f06d5be700c143a86459dea71c9af82045d1e1b9ce4dd55033bd4c9f05b`. It contains 452 source and example files, plus the staged diff. The manifest stores the Git state and ignored environment fingerprints without credential values. The original checkout matched all 188 source hashes and its starting Git state. The earlier preparation comparison still identifies the pre-existing `prisma/client.ts` difference. All writes occurred in the enhancement workspace and the disposable local services.

The database rehearsal verified 25 migrations, preserved 17 populated legacy tables, and restored 96 public tables. A synthetic 50,000-row dashboard rollup returned 28 grouped rows with totals matching 40,000 scoped raw rows. Median observed times were 20.52 ms for SQL grouping and 146.55 ms for application grouping. Hosted capacity remains unmeasured. [Database evidence](database-integrity-report.md)

| Check | Outcome |
| --- | --- |
| `npm.cmd audit --json`, `npm.cmd audit --omit=dev --json`, and the mobile `npm.cmd audit --json` | **PASSED.** Zero npm advisories. The web and mobile installed dependency trees also passed `npm.cmd ls --depth=0 --json`. |
| `npx.cmd --no-install prisma validate`, `npm.cmd run typecheck`, `npm.cmd run lint` | **PASSED.** ESLint reported 85 existing warnings and zero errors. |
| `npm.cmd run build` | **PASSED.** The final web build generated Prisma Client, compiled Next.js, passed TypeScript checks, and generated the production route output. |
| `node --test --test-concurrency=1` on all 13 workspace test files in two groups | **PASSED.** Six native and Supabase Auth/Storage cases passed in the first group. All 70 other cases passed in the second group with `SEED_AUTOMATION_TEST_DELIVERY=1`. Earlier full-suite attempts exposed the existing database's file access, the native fixture prerequisite, invoice-number collisions, and shared fixed-phone OTP throttling. The final source passed all 76 tests with zero skips. |
| `npm.cmd run db:verify`, `npm.cmd run warehouse:audit`, `node scripts/readiness-migrations.cjs --backup` | **PASSED** against loopback services. The fresh main database had no legacy audit rows. The populated migration and restore checks verified the stock and accounting records described in the database report. |
| `node scripts/readiness-http.cjs http://127.0.0.1:3000` and `node scripts/readiness-http.cjs http://127.0.0.1:3001 --unready` | **PASSED.** Both sets checked 14 routes. The complete schema returned readiness 200. The legacy-only schema returned readiness 503 and liveness 200. |
| Combined owner and employee Chrome smoke | **PASSED.** Used real isolated Auth sessions and exercised first-business selection, access to the main feature pages, denied employee catalog access, and a 390-pixel mobile exact-SKU lookup. |
| Feature-specific Chrome walkthroughs | **PASSED in the isolated scope.** They include private PDF output, an EDI fixture exchange, a signed webhook replay, customer email confirmation through Mailpit, private invoice access, and a mobile offline reload through the service worker. The marketplace walkthrough covers Shopify setup and staff denial. [Feature matrix](feature-completion-matrix.md) |
| `npm.cmd run worker:webhooks`, `worker:channels`, `worker:edi`, and `worker:automations`, with `-- --once --business step1-empty-worker-scope` | **PASSED.** Isolated worker entry points started and completed. The local `deploy:verify` negative check rejected local configuration as expected. |
| Mobile `npm.cmd run typecheck`, `npm.cmd run export:android`, and `npm.cmd run export:ios` | **PASSED.** Both Hermes bundles exported using host compiler execution. Signed native installation, physical scanning, and store acceptance remain **BLOCKED**. |
| `npm.cmd run worker:native-push -- --once` | **BLOCKED.** The isolated Expo push project and access token are required. |
| Hosted rollout and provider acceptance | **BLOCKED.** The dedicated database, Supabase, Stripe, Shopify, and EDI infrastructure and physical devices remain prerequisites. |

The first local database run encountered Windows file permissions and was moved to a fresh disposable cluster. The feature walkthroughs required host Chromium for PDF rendering. The packing harness waited for the issued slip. Mobile offline navigation passed with network failures applied to the Chrome page and service worker. The fixed-phone automated OTP cases finished before the final Chrome workflows started. The final test logs are `.workspace/step1-isolated-auth-tests.log` and `.workspace/step1-isolated-regression.log`.

See the [17-feature matrix](feature-completion-matrix.md), [security audit](SECURITY_AUDIT_REPORT.md), [deployment guide](DEPLOYMENT_GUIDE.md), [manual acceptance instructions](manual-acceptance-tests.md), and [release blockers](KNOWN_LIMITATIONS.md).

## 6 December 2026 follow-up

| Release stage | Decision |
| --- | --- |
| Partner code review | Ready. The enhanced source, local results and outstanding provider requirements are available for review. |
| Restricted staging | Ready for configuration with synthetic data and dedicated services. Hosted installation, roles, proxy and recovery still need acceptance. |
| Controlled pilot | Blocked on staging acceptance and successful verification of the providers and devices included in the pilot. |
| Production | Blocked on pilot sign-off, hosted recovery and operational acceptance. WooCommerce, Amazon and real EDI also block a release that includes them. |

The continuation upgraded the web runtime to Next.js 16.5.0 and React 19.3.1 and moved linting to ESLint 10.16.0. It kept webpack for the dev and production builds, moved request handling to Next's `proxy.ts` convention, and marked the signed-in businesses page as dynamic. The build completed without the earlier static-render diagnostics for that page.

| Files | Change |
| --- | --- |
| `package.json`, `package-lock.json`, `eslint.config.mjs`, `tsconfig.json`, `proxy.ts`, `scripts/workspace-services.cjs`, `app/(main)/businesses/page.tsx` | Updated the supported web toolchain, made linting an explicit check, kept the Supabase session logic in the proxy, and made the authenticated businesses route render on request. |
| `scripts/deployment.cjs`, `app/api/health/ready/route.ts`, `scripts/readiness-http.cjs`, `.env.deployment.example` | Hosted startup checks the runtime database marker. Readiness checks access to the application schema, and the HTTP probe accepts an explicit loopback port. |
| `app/staff/use-station-write.ts`, `components/ui/sidebar.tsx` | The station now renders retry availability from React state and keeps the pending request in a ref for event handlers. The sidebar skeleton has a stable width across rendering and hydration. |
| `tests/workspace{,-automations,-native}.test.cjs` | Added a startup marker rejection case. Automation and native OTP use fresh business scope so a previously disabled demo business cannot invalidate them. |

| Command or check | Result |
| --- | --- |
| `npm.cmd audit --json`, `npm.cmd audit --omit=dev --json` and mobile `npm.cmd audit --json` | **PASSED.** Zero known npm advisories. |
| `npm.cmd ci --ignore-scripts` in a clean scratch directory | **PASSED.** 705 packages. Three bundled Next lint plugins declare older ESLint peer ranges, which npm reported as warnings. |
| `npx.cmd --no-install prisma validate`, `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run build` | **PASSED.** Expanded ESLint coverage reported 85 warnings and zero errors. |
| `$env:SEED_AUTOMATION_TEST_DELIVERY='1'` followed by `npm.cmd run test:workspace` | **PASSED.** 75 cases across 13 test files, zero failed or skipped. The initial run identified two shared demo fixture dependencies and the rerun used fresh synthetic scope. |
| `npm.cmd run db:verify`, `npm.cmd run warehouse:audit`, `node scripts/readiness-migrations.cjs --backup` | **PASSED.** Verified 25 applied migrations and a 96-table restore. Legacy-scope inventory totals were 105 on hand, 24 reserved and 81 available. [Database integrity](database-integrity-report.md) |
| `node scripts/readiness-http.cjs http://127.0.0.1:3000` | **PASSED.** All 14 routes returned expected statuses. A second preview against an empty application schema returned readiness 503 while liveness returned 200. |
| `node .workspace/production-readiness/resume-browser.cjs` | **PASSED on rerun.** Chrome reached the first dashboard and the feature pages with a real isolated Auth session, denied catalog access to the employee, and accepted an exact SKU through keyboard entry at 390 CSS pixels. The earlier run reached the mobile view but timed out on the keyboard step. The successful run waited for the authorized inventory rows before submitting the lookup. |
| `npm.cmd run worker:webhooks`, `worker:channels`, `worker:edi`, `worker:automations` with `-- --once --business resume-readiness-empty` | **PASSED.** Local worker startup and empty-scope handling. The deployment preflight rejected the local setup as expected. |
| Mobile `npm.cmd run typecheck`, `npm.cmd run export:android`, `npm.cmd run export:ios` | **PASSED.** Exported both Hermes bundles. Signed installation and physical-device acceptance are **BLOCKED**. |
| `npm.cmd run worker:native-push -- --once` | **BLOCKED.** The entry point requested an isolated Expo project and access token before polling. |
| `node .workspace/production-readiness/dashboard-benchmark.cjs` | **PASSED.** On 50,000 synthetic rows, the query returned 28 grouped results instead of 40,000 raw rows with matching totals. Median time was 18.12 ms for the database rollup and 124.41 ms for application aggregation. Hosted capacity is **NOT RUN**. |
| `npm.cmd run workspace:verify` | **FAILED against the older baseline.** It still reports the pre-existing difference in the original `prisma/client.ts`. The 6 December checkpoint comparison matched all 188 original paths and the original Git state. |
| Hosted deployment, Stripe settlement, Shopify development-store operations, partner EDI, signed mobile installation | **BLOCKED.** Dedicated accounts, infrastructure and devices remain prerequisites. [Known limitations](KNOWN_LIMITATIONS.md) |

The verified source checkpoint contains 452 files. It is in `.workspace/production-readiness/resume-checkpoint-rjUCKe` with archive SHA-256 `591cb5ef8d45b0e290060db1564ec35e0f6d7ee88ba2c57361f24cd6504a32f1`. The original checkout's HEAD, status and 188 source hashes matched the checkpoint, as did the enhancement's environment digests and 27 migration files. The worktree remains local. Fresh logs use the `resume-` prefix in `.workspace/production-readiness`.

See the [17-feature matrix](feature-completion-matrix.md), [security results](SECURITY_AUDIT_REPORT.md), [deployment guide](DEPLOYMENT_GUIDE.md), and [manual acceptance tests](manual-acceptance-tests.md).

## 5 December 2026 results

5 December 2026. Work and tests ran in `retail_management_system-enhancement` using the isolated PostgreSQL, Supabase, Mailpit, and provider fixtures. The [feature matrix](feature-completion-matrix.md) follows all 17 items in Master Prompt 1. The [local manual checklist](manual-acceptance-tests.md) describes the steps to repeat.

## Readiness decisions

| Gate | Decision |
| --- | --- |
| Partner code review | Ready. The enhancement source, reproducible commands, fixture evidence, and open scope are available for review. |
| Restricted staging | Ready to configure with synthetic data and dedicated accounts. First deployment and acceptance on that infrastructure remain open. |
| Controlled pilot | Blocked until the staging role and recovery checks pass and each service the pilot uses has successful provider or device acceptance. |
| Production | Blocked by the pilot gates, deployment rehearsal, framework support window, and any missing integrations included in release scope. |

## Work completed

| Finding | Change |
| --- | --- |
| The dashboard displayed sample dollars, customers, sales, and profit. A clean session could also reach it without a selected shop. | `app/(main)/dashboard`, `lib/dashboard-data.ts`, and `components/dashboard` now show recorded sales, payments, and outstanding balances from authorized warehouses. The chart uses a bounded database rollup. A first visit selects a verified business and reloads the dashboard. |
| A new business could appear to save even when its owner membership or starting ledger accounts failed to provision. | `actions/businesses.ts` creates the business, membership, and eight ledger accounts in one transaction. |
| The warehouse workflow offered stock receiving before there was a connected product creation screen. | **Inventory → Product catalog** now lets administrators add categories and stock products using the existing services. Staff without administration rights receive a denial. |
| Deployment had a hard-coded Supabase image host, no health probes, and worker entry points that accepted only the local database marker. | The app uses the configured storage host. Health routes separate process liveness from database readiness. A deployment preflight, a separate example environment, and a staging/production database identity guard support dedicated hosted workers. Local workers keep their existing safety checks. |
| Synthetic channel and connection operations needed a stronger production boundary. Some unused legacy modules were declared as remotely callable actions even though they lacked equivalent access checks. | Shared fixture guards check the environment and exact isolated service addresses. Fixture channels are unavailable for import or new publication outside the sandbox. The dormant modules remain server-only. [Security details](SECURITY_AUDIT_REPORT.md) |

## Files changed since checkpoint

| Files | Change |
| --- | --- |
| `app/(auth)/{login,verify}/page.tsx`, `app/(main)/dashboard/{page.tsx,select-business/route.ts}`, `lib/dashboard-data.ts`, `components/dashboard/{DashboardCards,SalesChart,BillsTable}.tsx` | First sign-in uses a normal redirect to select a verified business. The dashboard uses scoped sales and exact financial totals. |
| `actions/{businesses,categories}.ts`, `app/(main)/inventory/page.tsx`, `app/(main)/inventory/catalog/{page,catalog-form}.tsx` | Starting accounts are part of the business transaction. Owner catalog entry and lookup use the shared product service and business-scoped categories. |
| `actions/{cashbook,expenses,logs,payment-terms,price-history,staff,tax-discount}.ts` | Dormant modules are server-only. |
| `lib/fixture-environment.ts`, `actions/channels.ts`, `app/(main)/bills/channels/page.tsx`, `lib/channels/{access,inbox,publications}.ts`, `lib/connections/local-provider.ts`, `lib/edi/sources.ts`, `lib/external-tabs/destination.ts`, `lib/webhooks/{destination,mail}.ts`, `lib/customer-portal/stripe.ts` | Test providers require the isolated services. Live Stripe checkout requires production mode. |
| `scripts/deployment.cjs`, `scripts/{automation,channel,native-push,webhook}-worker.cjs`, `app/api/health/{live,ready}/route.ts`, `next.config.ts`, `.env.deployment.example`, `.gitignore`, `package.json` | Deployment validation, database identity checks for hosted workers, health monitoring, and a configured image host. The package script list changed. The dependency versions and lockfiles are unchanged from checkpoint. |
| `scripts/readiness-{http,migrations}.cjs`, `tests/{workspace,workspace-customer-portal}.test.cjs` | Added HTTP probes, restore rehearsal, dashboard and config checks, and a complete new-business-to-payment regression. |
| `docs/feature-workspace.md`, `docs/readiness-report.md` and the seven linked release documents | Updated setup, evidence, compatibility, manual acceptance, and production gates. |

## Preservation

Before application edits, the checkpoint at `.workspace/production-readiness/checkpoint-hQSnhy` was extracted and all 436 files matched. Archive SHA-256 `ba56407b77c8f7ca838dee51eef66f120f3970c2b452e4cd09646d9723414d5b`. Its manifest records Git status, file hashes and environment key names and digests. The isolated database snapshot records migration checksums and the existing rolled-back attempt. Restore source into a separate directory and compare files before copying any change back. Keep configuration and valid database records in place.

No migration files were edited or added. The original `master` remained at `17a1b4fa89fcaa5ea6b6aa3e2d45eed4097ff62a`. The phase-start and final fingerprint both measured `ca14e348b8f9277865cf871de2d2d4c6e21ebac055286b90e1d8a2de53bea3d1`. The preparation comparison still reports 187 of 188 hashes and the existing leading blank line in `prisma/client.ts`. There were no pushes, merges, production connections, or deployments.

## Results and evidence

The fresh baseline passed 72 tests across 13 suites. Current-run logs and checkpoint evidence are under the ignored `.workspace/production-readiness` directory.

| Command | Status | Evidence |
| --- | --- | --- |
| `npm.cmd audit --json`, `npm.cmd audit --omit=dev --json`, and `npm.cmd audit --json` from `mobile` | PASSED | The public npm advisory service returned zero web, runtime, and mobile findings. |
| `npm.cmd run db:verify`, `npx.cmd --no-install prisma validate`, `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd run build` | PASSED | The isolated PostgreSQL marker and Prisma schema were verified. The final Next production build completed with lint and type checking. |
| `node scripts/readiness-migrations.cjs --backup` | PASSED | Fresh and legacy databases migrated, repeated deploys found no pending migration, and the restored database matched the migrated source. [Database evidence](database-integrity-report.md) |
| `npm.cmd run warehouse:audit` | PASSED | The non-destructive legacy audit reported 12 rows, 105 units, 24 reserved, 81 available, 21 movements, zero internally inconsistent rows, and zero cross-business rows in the current development database. |
| `node .workspace/production-readiness/dashboard-benchmark.cjs` | PASSED | The database rollup and application rollup matched. On 50,000 synthetic rows the scoped queries returned 28 grouped rows versus 40,000 raw rows. Median times were 18.45 ms and 136.83 ms on this workstation. Hosted capacity remains unmeasured. |
| `npm.cmd run test`, `test:provider`, `test:webhooks`, `test:external-tabs`, `test:channels`, `test:shopify`, `test:edi`, `test:automations`, `test:formulas`, `test:packing-plans`, `test:customer-portal`, `test:staff-mobile`, `test:native` | PASSED on rerun | 74 cases across 13 suites with no skipped cases. The first regression run was 73/74 after an isolated EDI worker invocation timed out. `npm.cmd run test:edi` reran all six EDI cases successfully. |
| `node scripts/readiness-http.cjs http://127.0.0.1:3000` and `node .workspace/production-dashboard-http.cjs` | PASSED | The final app returned the expected status for 14 routes. A real isolated Auth OTP session followed the first dashboard and business selection and loaded the catalog. The unavailable-database probe separately returned 503 with no error details. |
| `node .workspace/production-catalog-retry.cjs` | PASSED | Chrome verified the real dashboard, category and product creation, duplicate-SKU feedback, exact stored price, zero starting stock, and direct-route staff denial. Earlier attempts timed out in the reusable login harness. |
| `node .workspace/native-http-smoke.cjs` | PASSED | A real local OTP session read authorized inventory, rejected a foreign warehouse and stopped reading after device revocation. No physical device participated. |
| `npm.cmd run worker:webhooks`, `worker:channels`, `worker:edi` and `worker:automations` with `-- --once --business readiness-empty-worker-scope` | PASSED | The local guarded entry points finished. Delivery, retries, and restart cases are in their automated suites. `npm.cmd run deploy:verify` rejected the local configuration as expected. |
| `npm.cmd run worker:native-push -- --once` | BLOCKED | The command stopped before queue processing and reported that an isolated Expo push project and access token are required. |
| In `mobile`, `npm.cmd run typecheck`, `npx.cmd --no-install expo export --platform android`, and `npx.cmd --no-install expo export --platform ios` | PASSED | Android and iOS Hermes bundles exported. Native builds and installed-device checks are blocked. |
| Hosted database and workers, real payment settlement, Shopify merchant, EDI partner, physical devices | BLOCKED | Dedicated service accounts and targets are unavailable in this phase. [Release gates and next checks](KNOWN_LIMITATIONS.md) |

Production readiness still depends on the [deployment prerequisites](DEPLOYMENT_GUIDE.md) and [release blockers](KNOWN_LIMITATIONS.md).
