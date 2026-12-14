# SEED testing and quality assurance report

## Review environment

15 December 2026. Review source `4c63babba590e503d5b2645ff8fb351570b48b08`, Windows, Node 22.19.0, npm 11.4.2 and a newly created PostgreSQL 17.12 container bound to loopback. Supabase Auth, Storage and Mailpit ran in the isolated enhancement project. Provider contract tests used synthetic payloads. The documentation review introduces no application code or schema changes.

## Fresh results

| Check | Command used | Observed result |
| --- | --- | --- |
| Isolated database | `npm.cmd run db:verify`, `npm.cmd run db:migrate` | **PASSED.** Runtime and direct logins matched the marker. All 25 migrations applied. |
| Full serial regression | `npm.cmd run test:workspace` | **PASSED.** 80 tests across 13 files, zero failures and zero skips in 237.1 seconds. |
| Migration and restore | `node scripts/readiness-migrations.cjs --backup` | **PASSED.** Empty and legacy installations, repeat deploy and no drift. Preserved 17 populated legacy tables and restored 96 public tables. |
| Schema | `npx.cmd --no-install prisma validate` | **PASSED.** Prisma accepted the schema. |
| Lint | `npm.cmd run lint` | **PASSED.** Zero errors and 84 existing warnings. |
| App build and types | `npm.cmd run build`, `npm.cmd run typecheck` | **PASSED.** Optimized Next.js webpack build and TypeScript both exited successfully. |
| Dependency audit | `npm.cmd audit --json`, `npm.cmd audit --omit=dev --json`, plus `npm.cmd audit --json` from `mobile/` | **PASSED.** All three reported zero advisories. |
| Optimized HTTP and access | `node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3000`, then `node scripts/readiness-http.cjs http://127.0.0.1:3000` | **PASSED.** All 14 route checks, including liveness, readiness and private cache or denied download responses. |
| Authenticated Chrome | `node .workspace/production-readiness/resume-browser.cjs` | **PASSED.** Owner routes, employee catalog denial and mobile-width lookup. The harness is local evidence. Reproduce the flows with the acceptance guide. |
| Warehouse Chrome flow | `node .workspace/final-qa-browser-local.cjs warehouse` | **PASSED.** The owner received 10 and 2 units and transferred 3, leaving 7 and 5. Staff saw only the granted warehouse. |
| Android and iOS | `npm.cmd run typecheck`, `npm.cmd run export:android -- --output-dir ../.workspace/handover-review-20261215/android`, `npm.cmd run export:ios -- --output-dir ../.workspace/handover-review-20261215/ios` from `mobile/` | **PASSED.** Hermes exports and mobile type-check. Signed builds were outside this check. |

The isolated regression used `SEED_AUTOMATION_TEST_DELIVERY=1`, `SEED_WEBHOOK_LOCAL_RECEIVER=1` and `SEED_WEBHOOK_LOCAL_MAIL=1`. Run one serial suite before Chrome scenarios using the shared fixture phone OTPs.

## What the automated suites exercised

| File group | Evidence |
| --- | --- |
| `workspace.test.cjs` | Tenant and warehouse grants, stock, transfers, FIFO, slips, document versions, tags, connections, journal precision and historical term preservation. |
| `workspace-channels.test.cjs`, `workspace-shopify.test.cjs`, `workspace-edi.test.cjs` | Order mapping, duplicate handling, provider-shaped contract behavior, atomic rollback, restart, and recovery. |
| `workspace-automations.test.cjs`, `workspace-webhooks.test.cjs`, `workspace-external-tabs.test.cjs` | Schedule behavior, signed delivery, retry, exhausted attempts, URL origin rules and permission revocation. |
| `workspace-customer-portal.test.cjs`, `workspace-provider.test.cjs` | Customer scoping, verified access, private invoice and local Storage policy, checkout fixtures, exact posting, replay and refunds. |
| `workspace-formulas.test.cjs`, `workspace-packing-plans.test.cjs` | Decimal policy, versioning, eligibility, required dimensions, fit constraints and authorized overrides. |
| `workspace-staff-mobile.test.cjs`, `workspace-native.test.cjs` | Exact barcode reads, staff warehouse authorization, picking/replay, offline shell, native OTP and revoked token behavior. |

The end-to-end business fixture verified ten warehouse units received and dispatched, a separate INR 60 supplier payable, and a single INR 1,150 receipt with the customer balance closed to zero. The backup rehearsal kept the intentional legacy discrepancy as an audit finding and preserved historical stock and money. [Earlier per-case results and fixture details](TEST_RESULTS.md) · [Database evidence](database-integrity-report.md)

## Failures, gaps and release risk

No application verification step in the fresh table failed. The project retains known lint warnings and a PostgreSQL driver deprecation for overlapping operations on one transactional client. In the earlier baseline review, sandboxed Hermes execution failed and host execution passed. The fresh host run produced both bundles.

Hosted load, recovery with real managed services, signed native builds, physical scanners and printer/packaging acceptance were **not run**. Real Stripe settlement, Shopify store writes, partner EDI, managed delivery and Expo push with devices remain **blocked** by provider accounts, transport or hardware. WooCommerce and Amazon need implementation. Confirm GitHub Actions separately on the published commit. [Manual acceptance](manual-acceptance-tests.md) · [Release tasks](REMAINING_DEPLOYMENT_TASKS.md)
