# SEED verification results

Review date 14–15 December 2026. Windows, Node `22.19.0`, npm `11.4.2`, a new PostgreSQL `17.12` review container, and the enhancement's isolated Supabase Auth, Storage and Mailpit. Database writes used synthetic fixtures in the loopback review cluster. [Developer setup](DEVELOPER_SETUP.md)

## Build, security, and deployment checks

| Command | Expected | Actual | Status |
| --- | --- | --- | --- |
| `npm.cmd install --save-exact --ignore-scripts --no-audit --no-fund nodemailer@10.6.7` | Install the maintainer's patch | Only Nodemailer changed in the manifest and lockfile. Existing ESLint peer warnings appeared. | PASSED |
| `npm.cmd audit --json`, `npm.cmd audit --omit=dev --json` | Advisory check for the full and runtime web trees | Zero findings on the final lockfile. Maintainer advisory review independently identified the Nodemailer update. | PASSED |
| `npm.cmd audit --json` in `mobile` | Advisory check for the mobile tree | Zero findings. | PASSED |
| `npm.cmd ls --depth=0 --json` in root and `mobile` | Resolve installed direct dependencies | Both trees resolved. | PASSED |
| `npm.cmd run lint` | Zero lint errors | Zero errors and 84 warnings. | PASSED |
| `npm.cmd run build`, `npm.cmd run typecheck` | Generate Prisma Client, compile the optimized app, and type-check | Both completed with exit 0. | PASSED |
| `npx.cmd --no-install prisma validate` | Accept the schema | The installed Prisma CLI accepted the schema. | PASSED |
| `npm.cmd run deploy:verify` with local settings | Reject the local fixture deployment mode | Exited with code 1 and required staging or production. The workspace suite also exercised synthetic staging settings and runtime database identity. | PASSED |
| `npm.cmd run db:verify`, `npm.cmd run db:migrate`, `npm.cmd run fixture:auth` | Enforce the isolated database identity, migrate from empty, and provision synthetic identities | Both connection identities passed, 25 migrations applied, and fixture Auth users were ready. | PASSED |
| `npm.cmd run warehouse:audit` | Read the intended workspace audit table | Completed against the review cluster. The populated legacy rehearsal provides the historical row evidence. | PASSED |
| `node scripts/readiness-migrations.cjs --backup` | Rehearse empty and legacy upgrade, repeat deployment, schema comparison, and restoration | 25 migrations, zero drift, 17 populated legacy tables matched, and 96 public tables restored. One deliberate discrepancy was preserved and flagged. | PASSED |
| `npm.cmd run worker:<name> -- --once --business review-empty-worker-scope` for `webhooks`, `channels`, `edi`, `automations` | Start each worker with a disposable empty business scope and exit | All four passed. EDI required setting `SEED_EDI_TEST_ENABLED=1` for the local mailbox. | PASSED |
| `npm.cmd run worker:native-push -- --once` | Start and poll using a dedicated Expo push project | Required an isolated Expo project and access token. The workspace suite passed with fixture send and receipt responses. | BLOCKED |
| `npm.cmd run typecheck`, `npm.cmd run export:android -- --output-dir ../.workspace/review-checkpoint-68cc79028e96/android`, `npm.cmd run export:ios -- --output-dir ../.workspace/review-checkpoint-68cc79028e96/ios` in `mobile` | Type-check and produce both Hermes JS bundles | Type-check passed. The sandboxed Hermes compiler failed, and both exports passed on the host. | PASSED on host |
| `node .workspace/production-readiness/dashboard-benchmark.cjs` | Compare identical scoped sums for synthetic data across five rounds | 50,000 rows, 40,000 scoped records, 28 grouped rows. Median 17.03 ms for SQL grouping and 169.06 ms for transferring records and grouping in JavaScript. | PASSED |

## Workspace suites and complete business flow

Run against the isolated services with the synthetic database identity verified. The script runs all test files serially. Finish it before browser flows using the fixed local OTP.

```powershell
$env:SEED_AUTOMATION_TEST_DELIVERY = '1'
$env:SEED_WEBHOOK_LOCAL_RECEIVER = '1'
$env:SEED_WEBHOOK_LOCAL_MAIL = '1'
npm.cmd run test:workspace
```

The connected workflow creates a business and eight opening accounts, a warehouse, a product and a supplier, and receives eight units. A sale requests ten warehouse units and one dropship unit. A later two-unit receipt fills the shortage. Retried receipt and dispatch operations post one movement each. Supplier dispatch leaves warehouse stock unchanged and records INR 60.00 payable. The issued invoice and signed Stripe fixture event record one INR 1,150.00 receipt, close the balance to INR 0.00, and reconcile the same totals in Dashboard.

All **80 cases across 13 test files passed**, with zero failures and zero skips in 227.9 seconds. Each case below uses its named assertion as the expected behavior. These tests exercise the production domain code against disposable PostgreSQL and isolated Auth, Storage and Mailpit. External provider behavior uses fixtures where listed.

### workspace-automations.test.cjs

Synthetic operations and isolated Mailpit/receiver. Hosted delivery is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| stock threshold dry run and duplicate operations create one private notification | Assertions passed in 8775 ms. | PASSED |
| daylight-saving transitions preserve one intended occurrence per local day | Assertions passed in 3 ms. | PASSED |
| a scheduled run selects only overdue unpaid invoices in scope and preserves financial fields | Assertions passed in 882 ms. | PASSED |
| disabling and replacing rules cancels pending jobs; automation events cannot fan out | Assertions passed in 567 ms. | PASSED |
| invalid filters and revoked operators cannot produce partial effects | Assertions passed in 588 ms. | PASSED |
| filtered jobs send once to Mailpit and retry the same signed event at the sandbox receiver | Assertions passed in 1625 ms. | PASSED |

### workspace-channels.test.cjs

Fixture channels and synthetic source orders.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| preview, duplicate/concurrent events and source revisions use one sale, allocation and receivable | Assertions passed in 2917 ms. | PASSED |
| business, SKU, location, status and currency checks produce recoverable inbox entries | Assertions passed in 927 ms. | PASSED |
| shipment exports use local fulfillment and delayed revisions cannot change dispatched units | Assertions passed in 3726 ms. | PASSED |
| competing channels serialize local stock and cancellation recomputes buffer and quota | Assertions passed in 7127 ms. | PASSED |
| pause preserves pending work, cancellation protects packed and shipped units, and a tombstone bars late creation | Assertions passed in 7777 ms. | PASSED |
| an unauthorized publication fails safely and an active administrator can retry it once | Assertions passed in 6855 ms. | PASSED |

### workspace-customer-portal.test.cjs

Signed Stripe fixtures and synthetic accounts. Provider settlement is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| new business and warehouse reconcile mixed order, purchase receipt, FIFO, dispatch, and portal payment end to end | Assertions passed in 5291 ms. | PASSED |
| verified invitations expire and revoke independently of staff, and simultaneous acceptance has one membership | Assertions passed in 462 ms. | PASSED |
| an administrator can start portal enrollment from a customer without email and changing email revokes old access | Assertions passed in 680 ms. | PASSED |
| published customer files and shipment queries scope both business and Party and omit internal fields | Assertions passed in 970 ms. | PASSED |
| concurrent hosted checkout and replayed signed events post one exact receipt and scoped refund corrections | Assertions passed in 850 ms. | PASSED |
| bad signature, wrong mode, amount, currency, invoice, customer, and oversized webhook bodies do not post | Assertions passed in 694 ms. | PASSED |
| cancel, pending, async failure and capture after an offline payment reflect provider state without overposting | Assertions passed in 1064 ms. | PASSED |

### workspace-edi.test.cjs

Local versioned fixture mailbox. Partner certification is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| one allocation and one receivable across duplicate controls, two worker processes and different controls | Assertions passed in 13090 ms. | PASSED |
| invalid syntax, totals, and partially mapped orders commit no business effects; repair keeps the original mapping version | Assertions passed in 9364 ms. | PASSED |
| a failed ledger post rolls back the sale and stock allocation before each retry | Assertions passed in 11940 ms. | PASSED |
| purchase, immutable invoice, shipment and status round-trip with source links and no inbound postings | Assertions passed in 27132 ms. | PASSED |
| lease recovery, deadline, replay, receipt deduplication and acknowledgment keep history and identity | Assertions passed in 15375 ms. | PASSED |
| foreign business, staff and expired raw downloads are denied and original records remain | Assertions passed in 5807 ms. | PASSED |

### workspace-external-tabs.test.cjs

Loopback or approved-origin fixtures. Merchant framing is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| links and embeds share business membership, exact audiences and live warehouse permissions | Assertions passed in 1668 ms. | PASSED |
| HTTPS allowlists reject unsafe input and immediately remove revoked destinations from access | Assertions passed in 535 ms. | PASSED |
| the authenticated frame is origin-pinned and sandboxed, and the external redirect carries only the saved URL | Assertions passed in 117 ms. | PASSED |
| duplicate creation, concurrent moves, edits, disabling and removal keep navigation consistent | Assertions passed in 356 ms. | PASSED |

### workspace-formulas.test.cjs

Synthetic finance rules. Merchant policy approval is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| typed decimal examples round half up and enforce eligibility and expression limits | Assertions passed in 1953 ms. | PASSED |
| publication, customer scope, precedence, proration and reverting preserve earlier sale records | Assertions passed in 1983 ms. | PASSED |
| invalid and unauthorized requests fail atomically, including runtime calculation failure | Assertions passed in 321 ms. | PASSED |
| manual fees handle paid, not-due and charged invoices and post separate retry-safe charges and receipts | Assertions passed in 1309 ms. | PASSED |
| an explicitly enabled overdue automation posts one fee across separate worker occurrences | Assertions passed in 961 ms. | PASSED |

### workspace-native.test.cjs

Local Auth, PostgreSQL, and Expo fixture responses. Device acceptance is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| local Supabase OTP issues a hashed device session and does not accept website cookies | Assertions passed in 2676 ms. | PASSED |
| native warehouse enforces scopes and validates input while duplicate picks and shipping record one stock movement | Assertions passed in 1252 ms. | PASSED |
| an interrupted write can be resolved after re-enrollment, even when a delayed write races discard | Assertions passed in 796 ms. | PASSED |
| expired and revoked devices lose reads and writes, sign-in rotates tokens, and another account cannot revoke a device | Assertions passed in 703 ms. | PASSED |
| sandbox push queues a single private-preview-free notification, collects its receipt and skips revoked devices | Assertions passed in 921 ms. | PASSED |

### workspace-packing-plans.test.cjs

Synthetic geometry. Physical fit is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| known fixtures fit deterministically, and alternatives sort by carton volume | Assertions passed in 1579 ms. | PASSED |
| oversized, overweight, missing, fragile and prohibited-orientation cases report specific reasons | Assertions passed in 2 ms. | PASSED |
| manual validation rejects overlap, out of bounds, unsupported loads and missing or duplicate units | Assertions passed in 1 ms. | PASSED |
| authorized planning uses typed measurements, persists placements and invalidates them without stock effects | Assertions passed in 1799 ms. | PASSED |
| manual overrides preserve uncertainty and plan access is bound to active warehouse grants | Assertions passed in 527 ms. | PASSED |

### workspace-provider.test.cjs

Local Supabase Auth and Storage only.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| local fixed OTP and owner-scoped Storage permissions | Assertions passed in 988 ms. | PASSED |

### workspace-shopify.test.cjs

Provider-shaped fixtures. Real development-store acceptance is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| only the authorized same-organization development store is accepted and the token is encrypted and renewed | Assertions passed in 2238 ms. | PASSED |
| Shopify catalog, preview, durable pages and replay preserve exact source money and resolve mappings | Assertions passed in 2338 ms. | PASSED |
| stock compares and sets available with an idempotency key and a held Shopify inbox blocks publishing | Assertions passed in 1668 ms. | PASSED |
| a package exports fulfillment exactly once, recovers a lost response and updates tracking | Assertions passed in 1510 ms. | PASSED |

### workspace-staff-mobile.test.cjs

Local staff PWA/API. Physical scanner acceptance is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| mobile reads exact leading-zero barcodes, scoped order details, and reject altered warehouse and order identifiers | Assertions passed in 2188 ms. | PASSED |
| picked draft, packing, dispatch and delivery are atomic and replay stable identifiers | Assertions passed in 764 ms. | PASSED |
| invalid values, foreign origin, account changes and revoked grants cannot create or replay a package | Assertions passed in 513 ms. | PASSED |
| the service worker caches only the public allowlist and serves only a public offline fallback | Assertions passed in 12 ms. | PASSED |

### workspace-webhooks.test.cjs

Loopback receiver and local Mailpit. Hosted recipients are pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| denies unauthorized administration, validates filters and pins safe DNS answers | Assertions passed in 1619 ms. | PASSED |
| commits a minimal outbox with real orders and dispatch, rolls back and filters without duplicate events | Assertions passed in 3301 ms. | PASSED |
| recovers an abandoned lease, retries, rejects unsigned and redirected requests and deduplicates replay | Assertions passed in 12384 ms. | PASSED |
| pause holds pending work, and a verified local recipient gets one email on final failure | Assertions passed in 10745 ms. | PASSED |
| the worker rechecks the subscription operator's business authority at send time | Assertions passed in 2044 ms. | PASSED |

### workspace.test.cjs

The core suite uses isolated PostgreSQL and supplied request identity. Hosted behavior is covered by staging acceptance.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| database verification rejects a destination before opening a connection | Assertions passed in 1707 ms. | PASSED |
| deployment mode rejects fixture shortcuts, insecure settings and the wrong worker database before work | Assertions passed in 6 ms. | PASSED |
| the web server verifies its database name and role as well as the deployment marker | Assertions passed in 255 ms. | PASSED |
| dashboard totals are derived from sales and enforce warehouse and business scope | Assertions passed in 292 ms. | PASSED |
| profile changes require active staff and validate the requested fields | Assertions passed in 84 ms. | PASSED |
| legacy business and user operations enforce active membership and platform privileges | Assertions passed in 193 ms. | PASSED |
| concurrent first-business requests share one business, membership, and ledger | Assertions passed in 145 ms. | PASSED |
| inventory actions enforce session, active membership, role and product ownership | Assertions passed in 112 ms. | PASSED |
| physical stock retries, conflicting IDs, rollback and competing withdrawals | Assertions passed in 129 ms. | PASSED |
| legacy actions preserve stock effects and money calculations | Assertions passed in 1051 ms. | PASSED |
| legacy orders retain their selected payment term when it is retired | Assertions passed in 348 ms. | PASSED |
| concurrent manual journals preserve source records and exact debit and credit balances | Assertions passed in 383 ms. | PASSED |
| legacy return approval creates warehouse stock only for valid tracked items | Assertions passed in 290 ms. | PASSED |
| legacy payments serialize competing entries and post exact ledger balances | Assertions passed in 701 ms. | PASSED |
| 5 physical and demand for 8 backorders 3; partial receipt, replay, cancellation and dispatch reconcile | Assertions passed in 850 ms. | PASSED |
| concurrent orders, audited FIFO override, release, resume and tenant denial share the warehouse lock | Assertions passed in 756 ms. | PASSED |
| warehouse grants scope views, exports, legacy paths and atomic transfers | Assertions passed in 1011 ms. | PASSED |
| mixed orders isolate supplier shipments from stock and post each financial event once | Assertions passed in 2096 ms. | PASSED |
| warehouse packages split allocations, keep private slips, and ship and deliver exactly once | Assertions passed in 2521 ms. | PASSED |
| document templates and issued copies are scoped, immutable, and separate from stock and money | Assertions passed in 2098 ms. | PASSED |
| reporting tags cover source records, preserve history and count authorized multi-value transactions once | Assertions passed in 3419 ms. | PASSED |
| connection administration, callbacks, refresh and queued work enforce tenant and credential boundaries | Assertions passed in 1167 ms. | PASSED |

## Browser, external, and operational coverage

| Command | Expected | Actual | Status |
| --- | --- | --- | --- |
| `node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3000` and the same command on port `3001` with an incomplete synthetic database | Start the optimized artifact without changing schema or service configuration | Both loopback previews started. The second database contained just the business table. | PASSED |
| `node scripts/readiness-http.cjs http://127.0.0.1:3000` and `node scripts/readiness-http.cjs http://127.0.0.1:3001 --unready` | Verify liveness, schema readiness, denial status, and private caching | Both 14-route suites passed. Readiness returned 200 with the full schema and 503 with the incomplete schema. Both liveness probes returned 200. | PASSED |
| `node .workspace/production-readiness/resume-browser.cjs` | Verify authenticated navigation, role denial, and mobile SKU lookup | Chrome reached first-business selection and owner feature pages, denied the employee catalog route, and accepted exact SKU entry at 390 CSS pixels. The local harness is retained as review evidence. | PASSED |
| `node .workspace/final-qa-browser-local.cjs warehouse` | Exercise receiving, transfer and warehouse grant denial through Chrome | Owner received 10 and 2 units and transferred 3, leaving 7 and 5. Staff could see only the granted warehouse and was denied the other warehouse's direct URL. The local harness is retained as review evidence. | PASSED |

| Check | Expected acceptance | Actual limitation | Status |
| --- | --- | --- | --- |
| Shopify development store | Installed binding, order import, inventory and fulfillment writes | Proprietary store credentials and a dedicated development store are required. Contract tests use provider-shaped fixtures. | BLOCKED |
| WooCommerce and Amazon | Order, stock and settlement workflows | Adapters, credentials, and approved merchant mappings are outstanding. | BLOCKED |
| Real EDI | Certified partner mapping and secure transport | Local fixture transport and test messages were exercised. Partner specifications and approval are required. | BLOCKED |
| Stripe Sandbox | Real settlement, refund, signed callbacks and reconciliation | A dedicated Stripe test merchant and sandbox credentials are required. Tests use signed fixture events. | BLOCKED |
| Hosted staging and restore | Deployment role, edge headers, backup/restore, managed email, capacity | Hosting selection, dedicated service provisioning, representative data and access are pending. | NOT RUN |
| Signed Android/iOS builds, physical scanners and push | Install and run on representative devices with Expo/FCM/APNs | Signing, platform toolchains, devices and a push project are required. Native API and bundle checks ran. | BLOCKED |
| Physical carton fit and printer acceptance | Store staff confirm dimensions, weight and printed output | Representative materials, printer and carrier process are needed. | NOT RUN |
| GitHub Actions runner for this revision | Run the expanded PostgreSQL suites on the GitHub branch | The local equivalent suites ran as part of the full regression run. The hosted runner requires branch publication. | NOT RUN |

See the [pre-deployment checklist](PRE_DEPLOYMENT_CHECKLIST.md) for acceptance owners and release impact.
