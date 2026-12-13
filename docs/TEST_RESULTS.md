# SEED verification results

Review date 13 December 2026. Windows, Node `22.19.0`, npm `11.4.2`, PostgreSQL `17.6`, and isolated Supabase Auth, Storage and Mailpit. All database writes used synthetic fixtures in the loopback review cluster. [Developer setup](DEVELOPER_SETUP.md)

## Build, security, and deployment checks

| Command | Expected | Actual | Status |
| --- | --- | --- | --- |
| `npm.cmd install nodemailer@10.6.5 --save-exact --ignore-scripts --no-audit --no-fund` | Install the first release patched by the maintainer | Only Nodemailer and its lock entry changed. Existing ESLint peer warnings appeared. | PASSED |
| `npm.cmd audit --json`, `npm.cmd audit --omit=dev --json` | Advisory check for the full and runtime web trees | Zero findings on the final lockfile. Maintainer advisory review independently identified the Nodemailer update. | PASSED |
| `npm.cmd audit --json` in `mobile` | Advisory check for the mobile tree | Zero findings. | PASSED |
| `npm.cmd ls --depth=0 --json` in root and `mobile` | Resolve installed direct dependencies | Both trees resolved. | PASSED |
| `npm.cmd run lint` | Zero lint errors | Zero errors and 84 warnings. | PASSED |
| `npm.cmd run build`, `npm.cmd run typecheck` | Generate Prisma Client, compile the optimized app, and type-check | Both completed with exit 0. | PASSED |
| `.\node_modules\.bin\prisma.cmd validate` | Accept the schema | The installed Prisma CLI accepted the schema. | PASSED |
| `npm.cmd run deploy:verify` with synthetic staging configuration | Validate hosting inputs without connecting to a hosted service | Accepted the supplied syntax, web role and database selectors. | PASSED |
| `npm.cmd run db:verify`, `npm.cmd run db:migrate`, `npm.cmd run fixture:auth` | Enforce the isolated database identity, migrate from empty, and provision synthetic identities | Both connection identities passed, 25 migrations applied, and fixture Auth users were ready. | PASSED |
| `npm.cmd run warehouse:audit` | Read the intended workspace audit table | Completed against the review cluster. The populated legacy rehearsal provides the historical row evidence. | PASSED |
| `node scripts/readiness-migrations.cjs --backup` | Rehearse empty and legacy upgrade, repeat deployment, schema comparison, and restoration | 25 migrations, zero drift, 17 populated legacy tables matched, and 96 public tables restored. One deliberate discrepancy was preserved and flagged. | PASSED |
| `node --test --test-name-pattern 'concurrent first-business\|verifies its database name' tests/workspace.test.cjs` before the provisioning fix | Concurrent onboarding uses the same business | Deployment identity passed. Onboarding returned two different business IDs and failed the assertion. The final suite reran both checks. | FAILED before correction |
| `npm.cmd run worker:<name> -- --once --business seed-production-empty-worker` for `webhooks`, `channels`, `edi`, `automations` | Start each worker with a disposable empty business scope and exit | Each loopback worker ran. Native push service calls were exercised with fixture responses in its suite. | PASSED |
| `npm.cmd run typecheck`, `npm.cmd run export:android -- --output-dir ../.workspace/seed-production-android`, `npm.cmd run export:ios -- --output-dir ../.workspace/seed-production-ios` in `mobile` | Type-check and produce both Hermes JS bundles | Android and iOS bundles exported on the host. | PASSED |
| `node .workspace/production-readiness/dashboard-benchmark.cjs` | Compare identical scoped sums for synthetic data across 5 rounds | 50,000 rows, 40,000 scoped records, 28 grouped rows. Median 23.30 ms for SQL grouping and 179.44 ms for transferring records and grouping in JavaScript. This measures a local query pattern. | PASSED |

## Workspace suites and complete business flow

Set `SEED_AUTOMATION_TEST_DELIVERY=1`, `SEED_WEBHOOK_LOCAL_RECEIVER=1`, and `SEED_WEBHOOK_LOCAL_MAIL=1` for the isolated test process. The exact grouped runner is shown below. It separates the real local Auth tests from the other database suites to avoid overlapping fixed-OTP requests.

```powershell
node --test --test-concurrency=1 tests/workspace-native.test.cjs tests/workspace-provider.test.cjs
$suites=(Get-ChildItem tests -Filter 'workspace*.test.cjs' | Where-Object {$_.Name -notin 'workspace-native.test.cjs','workspace-provider.test.cjs'}).FullName
node --test --test-concurrency=1 @suites
```

The connected workflow creates a business and eight opening accounts, a warehouse, a product and a supplier, and receives eight units. A sale requests ten warehouse units and one dropship unit. A later two-unit receipt fills the shortage. Retried receipt and dispatch operations post one movement each. Supplier dispatch leaves warehouse stock unchanged and records INR 60.00 payable. The issued invoice and signed Stripe fixture event record one INR 1,150.00 receipt, close the balance to INR 0.00, and reconcile the same totals in Dashboard.

All **78 cases across 13 test files passed**, with zero failures and zero skips. Each case below uses its named assertion as the expected behavior.

### workspace-automations.test.cjs

Synthetic operations and isolated Mailpit/receiver. Hosted delivery is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| stock threshold dry run and duplicate operations create one private notification | Assertions passed in 7987 ms. | PASSED |
| daylight-saving transitions preserve one intended occurrence per local day | Assertions passed in 3 ms. | PASSED |
| a scheduled run selects only overdue unpaid invoices in scope and preserves financial fields | Assertions passed in 581 ms. | PASSED |
| disabling and replacing rules cancels pending jobs; automation events cannot fan out | Assertions passed in 365 ms. | PASSED |
| invalid filters and revoked operators cannot produce partial effects | Assertions passed in 395 ms. | PASSED |
| filtered jobs send once to Mailpit and retry the same signed event at the sandbox receiver | Assertions passed in 1399 ms. | PASSED |

### workspace-channels.test.cjs

Fixture channels and synthetic source orders.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| preview, duplicate/concurrent events and source revisions use one sale, allocation and receivable | Assertions passed in 3356 ms. | PASSED |
| business, SKU, location, status and currency checks produce recoverable inbox entries | Assertions passed in 654 ms. | PASSED |
| shipment exports use local fulfillment and delayed revisions cannot change dispatched units | Assertions passed in 4495 ms. | PASSED |
| competing channels serialize local stock and cancellation recomputes buffer and quota | Assertions passed in 7412 ms. | PASSED |
| pause preserves pending work, cancellation protects packed and shipped units, and a tombstone bars late creation | Assertions passed in 9124 ms. | PASSED |
| an unauthorized publication fails safely and an active administrator can retry it once | Assertions passed in 8766 ms. | PASSED |

### workspace-customer-portal.test.cjs

Signed Stripe fixtures and synthetic accounts. Provider settlement is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| new business and warehouse reconcile mixed order, purchase receipt, FIFO, dispatch, and portal payment end to end | Assertions passed in 4946 ms. | PASSED |
| verified invitations expire and revoke independently of staff, and simultaneous acceptance has one membership | Assertions passed in 287 ms. | PASSED |
| an administrator can start portal enrollment from a customer without email and changing email revokes old access | Assertions passed in 452 ms. | PASSED |
| published customer files and shipment queries scope both business and Party and omit internal fields | Assertions passed in 594 ms. | PASSED |
| concurrent hosted checkout and replayed signed events post one exact receipt and scoped refund corrections | Assertions passed in 433 ms. | PASSED |
| bad signature, wrong mode, amount, currency, invoice, customer, and oversized webhook bodies do not post | Assertions passed in 405 ms. | PASSED |
| cancel, pending, async failure and capture after an offline payment reflect provider state without overposting | Assertions passed in 446 ms. | PASSED |

### workspace-edi.test.cjs

Local versioned fixture mailbox. Partner certification is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| one allocation and one receivable across duplicate controls, two worker processes and different controls | Assertions passed in 12742 ms. | PASSED |
| invalid syntax, totals, and partially mapped orders commit no business effects; repair keeps the original mapping version | Assertions passed in 7219 ms. | PASSED |
| a failed ledger post rolls back the sale and stock allocation before each retry | Assertions passed in 13162 ms. | PASSED |
| purchase, immutable invoice, shipment and status round-trip with source links and no inbound postings | Assertions passed in 29534 ms. | PASSED |
| lease recovery, deadline, replay, receipt deduplication and acknowledgment keep history and identity | Assertions passed in 13822 ms. | PASSED |
| foreign business, staff and expired raw downloads are denied and original records remain | Assertions passed in 5605 ms. | PASSED |

### workspace-external-tabs.test.cjs

Loopback or approved-origin fixtures. Merchant framing is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| links and embeds share business membership, exact audiences and live warehouse permissions | Assertions passed in 1854 ms. | PASSED |
| HTTPS allowlists reject unsafe input and immediately remove revoked destinations from access | Assertions passed in 351 ms. | PASSED |
| the authenticated frame is origin-pinned and sandboxed, and the external redirect carries only the saved URL | Assertions passed in 90 ms. | PASSED |
| duplicate creation, concurrent moves, edits, disabling and removal keep navigation consistent | Assertions passed in 249 ms. | PASSED |

### workspace-formulas.test.cjs

Synthetic finance rules. Merchant policy approval is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| typed decimal examples round half up and enforce eligibility and expression limits | Assertions passed in 2087 ms. | PASSED |
| publication, customer scope, precedence, proration and reverting preserve earlier sale records | Assertions passed in 1634 ms. | PASSED |
| invalid and unauthorized requests fail atomically, including runtime calculation failure | Assertions passed in 252 ms. | PASSED |
| manual fees handle paid, not-due and charged invoices and post separate retry-safe charges and receipts | Assertions passed in 971 ms. | PASSED |
| an explicitly enabled overdue automation posts one fee across separate worker occurrences | Assertions passed in 705 ms. | PASSED |

### workspace-native.test.cjs

Local Auth, PostgreSQL, and Expo fixture responses. Device acceptance is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| local Supabase OTP issues a hashed device session and does not accept website cookies | Assertions passed in 4527 ms. | PASSED |
| native warehouse enforces scopes and validates input while duplicate picks and shipping record one stock movement | Assertions passed in 1178 ms. | PASSED |
| an interrupted write can be resolved after re-enrollment, even when a delayed write races discard | Assertions passed in 541 ms. | PASSED |
| expired and revoked devices lose reads and writes, sign-in rotates tokens, and another account cannot revoke a device | Assertions passed in 362 ms. | PASSED |
| sandbox push queues a single private-preview-free notification, collects its receipt and skips revoked devices | Assertions passed in 623 ms. | PASSED |

### workspace-packing-plans.test.cjs

Synthetic geometry. Physical fit is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| known fixtures fit deterministically, and alternatives sort by carton volume | Assertions passed in 1661 ms. | PASSED |
| oversized, overweight, missing, fragile and prohibited-orientation cases report specific reasons | Assertions passed in 1 ms. | PASSED |
| manual validation rejects overlap, out of bounds, unsupported loads and missing or duplicate units | Assertions passed in 1 ms. | PASSED |
| authorized planning uses typed measurements, persists placements and invalidates them without stock effects | Assertions passed in 1599 ms. | PASSED |
| manual overrides preserve uncertainty and plan access is bound to active warehouse grants | Assertions passed in 327 ms. | PASSED |

### workspace-provider.test.cjs

Local Supabase Auth and Storage only.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| local fixed OTP and owner-scoped Storage permissions | Assertions passed in 2684 ms. | PASSED |

### workspace-shopify.test.cjs

Provider-shaped fixtures. Real development-store acceptance is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| only the authorized same-organization development store is accepted and the token is encrypted and renewed | Assertions passed in 2500 ms. | PASSED |
| Shopify catalog, preview, durable pages and replay preserve exact source money and resolve mappings | Assertions passed in 2239 ms. | PASSED |
| stock compares and sets available with an idempotency key and a held Shopify inbox blocks publishing | Assertions passed in 1078 ms. | PASSED |
| a package exports fulfillment exactly once, recovers a lost response and updates tracking | Assertions passed in 1075 ms. | PASSED |

### workspace-staff-mobile.test.cjs

Local staff PWA/API. Physical scanner acceptance is pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| mobile reads exact leading-zero barcodes, scoped order details, and reject altered warehouse and order identifiers | Assertions passed in 2730 ms. | PASSED |
| picked draft, packing, dispatch and delivery are atomic and replay stable identifiers | Assertions passed in 740 ms. | PASSED |
| invalid values, foreign origin, account changes and revoked grants cannot create or replay a package | Assertions passed in 305 ms. | PASSED |
| the service worker caches only the public allowlist and serves only a public offline fallback | Assertions passed in 8 ms. | PASSED |

### workspace-webhooks.test.cjs

Loopback receiver and local Mailpit. Hosted recipients are pending.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| denies unauthorized administration, validates filters and pins safe DNS answers | Assertions passed in 1869 ms. | PASSED |
| commits a minimal outbox with real orders and dispatch, rolls back and filters without duplicate events | Assertions passed in 3661 ms. | PASSED |
| recovers an abandoned lease, retries, rejects unsigned and redirected requests and deduplicates replay | Assertions passed in 12630 ms. | PASSED |
| pause holds pending work, and a verified local recipient gets one email on final failure | Assertions passed in 11117 ms. | PASSED |
| the worker rechecks the subscription operator's business authority at send time | Assertions passed in 2031 ms. | PASSED |

### workspace.test.cjs

The core suite uses isolated PostgreSQL and supplied request identity. Hosted behavior is covered by staging acceptance.

| Test and expected behavior | Actual | Status |
| --- | --- | --- |
| database verification rejects a destination before opening a connection | Assertions passed in 1618 ms. | PASSED |
| deployment mode rejects fixture shortcuts, insecure settings and the wrong worker database before work | Assertions passed in 4 ms. | PASSED |
| the web server verifies its database name and role as well as the deployment marker | Assertions passed in 349 ms. | PASSED |
| dashboard totals are derived from sales and enforce warehouse and business scope | Assertions passed in 185 ms. | PASSED |
| profile changes require active staff and validate the requested fields | Assertions passed in 107 ms. | PASSED |
| legacy business and user operations enforce active membership and platform privileges | Assertions passed in 159 ms. | PASSED |
| concurrent first-business requests share one business, membership, and ledger | Assertions passed in 107 ms. | PASSED |
| inventory actions enforce session, active membership, role and product ownership | Assertions passed in 135 ms. | PASSED |
| physical stock retries, conflicting IDs, rollback and competing withdrawals | Assertions passed in 136 ms. | PASSED |
| legacy actions preserve stock effects and money calculations | Assertions passed in 813 ms. | PASSED |
| legacy return approval creates warehouse stock only for valid tracked items | Assertions passed in 170 ms. | PASSED |
| legacy payments serialize competing entries and post exact ledger balances | Assertions passed in 503 ms. | PASSED |
| 5 physical and demand for 8 backorders 3; partial receipt, replay, cancellation and dispatch reconcile | Assertions passed in 807 ms. | PASSED |
| concurrent orders, audited FIFO override, release, resume and tenant denial share the warehouse lock | Assertions passed in 617 ms. | PASSED |
| warehouse grants scope views, exports, legacy paths and atomic transfers | Assertions passed in 515 ms. | PASSED |
| mixed orders isolate supplier shipments from stock and post each financial event once | Assertions passed in 1302 ms. | PASSED |
| warehouse packages split allocations, keep private slips, and ship and deliver exactly once | Assertions passed in 1418 ms. | PASSED |
| document templates and issued copies are scoped, immutable, and separate from stock and money | Assertions passed in 1212 ms. | PASSED |
| reporting tags cover source records, preserve history and count authorized multi-value transactions once | Assertions passed in 1486 ms. | PASSED |
| connection administration, callbacks, refresh and queued work enforce tenant and credential boundaries | Assertions passed in 645 ms. | PASSED |

## Browser, external, and operational coverage

| Command | Expected | Actual | Status |
| --- | --- | --- | --- |
| `npm.cmd start -- --hostname 127.0.0.1 --port 3000` and the same command on port `3001` with a legacy-only database | Start the optimized artifact without changing schema or service configuration | Both loopback previews reported ready in 758 ms. This startup measurement excludes build and request processing. | PASSED |
| `node scripts/readiness-http.cjs http://127.0.0.1:3000` and `node scripts/readiness-http.cjs http://127.0.0.1:3001 --unready` | Verify liveness, schema readiness, denial status, and private caching | Both 14-route suites passed. Readiness was 200 with the full schema and 503 with the legacy-only schema. | PASSED |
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

See the [pre-deployment checklist](PRE_DEPLOYMENT_CHECKLIST.md) for acceptance owners and release impact.
