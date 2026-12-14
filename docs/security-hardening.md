# SEED security hardening

Reviewed on 5 December 2026 in `retail_management_system-enhancement` with isolated PostgreSQL, Supabase Auth and Storage, and Mailpit. This report records the current security review alongside the [17-feature QA report](final-qa-report.md) and the [readiness guide](readiness-guide.md).

The patched build is suitable for restricted staging with synthetic data and dedicated test credentials once the staging configuration is in place. Production release approval remains open pending hosted configuration, provider and physical device acceptance, and operational recovery checks.

## Before and after

| Area | Before this phase | Change and remaining scope |
| --- | --- | --- |
| Web dependencies | npm reported 30 affected package entries, including four critical, 19 high, four moderate and three low. Entries include transitive dependencies and their parent packages. | The final full and runtime-only web audits reported zero entries. Next.js stayed on the maintenance release line, from 15.3.2 to 15.5.29. React and React DOM moved from 19.1.0 to 19.1.8. Next's resolved PostCSS moved to 8.5.34 through a scoped override. |
| Database tooling | Prisma 6.12.0 was installed. Prisma 6 reached end of support on 19 November 2026. | Prisma CLI and Client now use 7.10.1 and the PostgreSQL adapter. The CLI reads `DIRECT_URL` first and runtime reads `DATABASE_URL`. The schema keeps the same models, relations and generated client imports. All 25 SQL migration files were preserved. |
| Supabase and related packages | Supabase JS 2.49.4 used an affected Auth dependency. The audit also flagged Nodemailer 7.0.3, Sharp 0.34.1, Zod 3.25.75, UUID 11.1.0 and transitive packages. | Supabase JS 2.120.0 and SSR 0.12.7, Nodemailer 10.6.3, Sharp 0.35.6, Zod 4.6.7 and UUID 11.1.1 passed the final dependency audit. The lockfile also updates ESLint to 9.39.5, Tailwind to 4.3.5 and affected dependencies in the build toolchain. ESLint 9 is end of life and remains a development dependency for the existing Next 15 lint integration. |
| Expo dependencies | npm reported three moderate entries through Expo fingerprint and minimatch. | Expo remains on 58.1.1. The scoped fingerprint override resolves minimatch to 11.0.10. The mobile audit reported zero entries. |
| Profile email changes | The application mailed a code before checking the session and relied on editable profile metadata to authorize an administrator email update. The code had no application-enforced expiry or one-time use. The browser logged the code and displayed a badge based on metadata. | An active staff session requests the change through Supabase Auth. The Auth provider issues and verifies the links. The browser displays the verification status from the Auth identity. Profile edits accept the supported name and image fields. Sign-in actions return status and keep session credentials in the existing Supabase session flow. The local Auth setting now enables email confirmations, which the provider requires to enforce dual confirmation. |
| Authorization in older user and business code | Some legacy business actions accepted disabled staff with a still-valid Auth session. An unused user action module exposed server-action declarations with unrestricted data access and mutations. | Disabled staff are denied by the older business actions. The user module is server-only. Sensitive operations require an active platform administrator, and a business list requires active administration of that business. The previous build had no user-module UI call sites. |
| Session refresh and callback | Middleware updated only response cookies. A refreshed session could leave older cookies visible to the same downstream request. Auth cookie cache headers were not preserved across response choices. | Middleware forwards the refreshed cookies to the request and browser and preserves private no-store headers. The existing staff Auth callback verifies the code on the server and responds without caching or sending a referrer. Build tracing is scoped to the enhancement root. |
| Portal form compatibility | A production-browser regression after the dependency update saved a customer email but left the form waiting. A subsequent attempt showed the success message while the invitation button stayed disabled. | The forms now finish the authorized action and use a fresh document request for updated records. The tab retains only a short confirmation message across reload. An invitation link remains in the current page with a **Revoke invitation** control. Stock, balances, document checks, and payment idempotency use the existing services. |

Official references were checked during this phase. [Next.js support policy](https://nextjs.org/support-policy) · [Next.js 15.5.29](https://github.com/vercel/next.js/releases/tag/v15.5.29) · [React releases](https://react.dev/versions) · [Prisma release status](https://www.prisma.io/docs/orm/release-status) · [Supabase Auth advisory](https://github.com/supabase/auth-js/security/advisories/GHSA-8r88-6cj9-9fh5) · [Supabase email change](https://supabase.com/docs/reference/javascript/auth-updateuser) · [PostCSS advisory](https://github.com/advisories/GHSA-6g55-p6wh-862q) · [minimatch advisory](https://github.com/advisories/GHSA-c859-jr93-m5j4) · [ESLint version support](https://eslint.org/version-support/)

The local Supabase CLI 3.4.0 stack runs Auth 2.198.0 and Storage 1.98.8. Both versions are above the patched thresholds in the vendor advisories reviewed for those services. The npm audits cover the application dependency trees. Verify the actual image versions and scan the deployed image in staging. [Supabase Auth advisories](https://github.com/supabase/auth/security/advisories) · [Supabase Storage advisories](https://github.com/supabase/storage/security/advisories)

## Changed files

| Files | Purpose |
| --- | --- |
| `package.json`, `package-lock.json` | Maintained web runtime and patched dependencies. Added the Prisma PostgreSQL adapter and pg. Removed the separate Nodemailer types package because Nodemailer now ships types. |
| `mobile/package.json`, `mobile/package-lock.json` | Scoped patched minimatch to Expo's fingerprint tool. |
| `.env.example`, `lib/app-origin.ts`, `supabase/config.jsonc`, `next.config.ts` | Canonical staff callback origin, provider confirmation setting, and enhancement-only Next build tracing. |
| `actions/auth.ts`, `components/UserEmail.tsx`, `middleware.ts`, `supabase/server.ts`, removed `supabase/admin.ts` | Staff email change, bounded profile edits, server-only Auth helper, status-only sign-in actions, and private cookie refresh. Removed the unused privilege-bearing client. |
| Replaced `app/(auth)/auth/callback/page.tsx` with `app/(auth)/auth/callback/route.ts` | Exchange the provider callback code server-side on the existing URL. |
| `actions/businesses.ts`, `actions/users.ts`, `tests/workspace.test.cjs` | Check active account and business rights. Restrict platform operations. Cover denied and permitted operations with the isolated fixture database. |
| `prisma.config.ts`, `prisma/client.ts`, `prisma/connection.cjs`, `prisma/schema.prisma`, `scripts/workspace-services.cjs`, `scripts/readiness-migrations.cjs` | Prisma 7 URL configuration, shared PostgreSQL adapter, workspace identity guards, and fresh and legacy migration rehearsals. |
| `actions/accounting.ts`, `actions/accounts.ts`, `actions/dropship.ts`, `actions/expenses.ts`, `actions/formulas.ts`, `actions/inventory.ts`, `actions/parties.ts`, `actions/products.ts`, `actions/purchases.ts`, `actions/quotations.ts`, `actions/sales.ts` | Update the Prisma Decimal import used by existing stock and money operations. |
| `lib/channels/inbox.ts`, `lib/commercial-money.ts`, `lib/customer-portal/documents.ts`, `lib/customer-portal/payments.ts`, `lib/document-data.ts`, `lib/edi/sources.ts`, `lib/edi/worker.ts`, `lib/formulas/domain.ts`, `lib/formulas/engine.ts`, `lib/reporting-tag-records.ts`, `lib/shopify/orders.ts`, `lib/tagged-report.ts` | Update the same Decimal import across shared services. |
| `lib/automation/contracts.ts`, `lib/customer-portal/stripe.ts`, `lib/shopify/client.ts` | Preserve validation of automation thresholds, Stripe payloads and Shopify mappings with Zod 4. |
| `actions/customer-portal.ts`, `lib/customer-portal/access.ts`, `app/portal/portal-form.tsx`, `app/portal/layout.tsx`, `app/portal/page.tsx`, `app/(main)/settings/customer-portal/page.tsx`, `app/(main)/settings/page.tsx` | Finish portal writes before loading a fresh page, show the saved result, and keep a newly created invitation available to copy or revoke. Use document navigation for portal tabs and customer selection. Existing business and customer checks still run server-side. |
| `docs/security-hardening.md`, `docs/feature-workspace.md`, `docs/readiness-guide.md`, `docs/readiness-report.md`, `docs/final-qa-report.md` | Record the checkpoint, setup, verification and release gates. |

## Application review coverage

| Area | Controls reviewed and local regression evidence |
| --- | --- |
| Authentication and database authorization | Auth identity is checked server-side. Business and warehouse services resolve active membership and warehouse grants against PostgreSQL. The core tests cover anonymous, cross-business and warehouse denial, legacy authorization, concurrent stock operations and financial totals. The fixture database guard checks both URLs and database identity. |
| Customer portal, payments and files | The portal resolves the verified Auth identity to active customer membership. Private PDFs, inventory and analytics exports, slips, channel downloads and raw EDI payloads have scoped access. The portal and core suites cover unauthorized documents, customer isolation, signed event verification, duplicate event delivery and payment races. |
| Storage, credentials and outbound calls | The local image buckets carry public avatars and logos with restricted writes and deletion. Private documents use authorized server routes. The connection suite checks encrypted connection credentials and callback ownership. Webhook and external-tab tests exercise destination validation, signatures, retry and authorization. |
| Workers and integrations | Worker suites exercise fixture channel, Shopify, EDI, webhook, automation and native push processing. They include cross-business scopes, recoverable failures, replays and delayed results. Live provider, proxy and deployment configuration require separate staging verification. |

## Local setup and recovery

From the enhancement directory use Node 22.12 or newer in a supported even-numbered release. This review used Node 22.19.0 and npm 11.4.2.

```powershell
Set-Location '<path-to-enhancement-checkout>'
npm.cmd ci
npx.cmd --no-install prisma generate
npm.cmd run db:verify
npm.cmd run db:migrate
npm.cmd run dev:workspace
```

Use the isolated configuration in [workspace setup](feature-workspace.md). Keep `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL` and the local Auth keys pointed at the enhancement services. Set `SEED_APP_ORIGIN` to the app's canonical origin and allow-list its exact `/auth/callback` URL in Supabase. The local project already allows `http://127.0.0.1:3000/auth/callback`. Enable both **Confirm email** and **Secure email change** in staging and use the Supabase email-change link template. Repeat the two-inbox check against the actual staging configuration. Existing worker commands are in the [readiness guide](readiness-guide.md#workers-and-schedules). [Supabase Auth configuration](https://supabase.com/docs/guides/local-development/cli/config#authemaildouble_confirm_changes)

The pre-change archive is `.workspace/security-hardening/checkpoint-1Sb97A/enhancement-source.tar.gz`. Its SHA-256 is `e0db5297a48c24c60eae30ff3f3dbb1e5831821d2436d931353692be461705d1`. All 433 source files were extracted into a separate directory and checked against the manifest. To recover, extract the archive into a fresh directory, check the manifest, reinstall from its lockfiles and compare the files you want to restore. Keep local credentials and all databases in place. The earlier code includes the security issues in this report, so reserve checkpoint recovery for isolated diagnosis.

The original source and Git fingerprint matched the snapshot taken immediately before this phase. The preparation check reports 187 of 188 matching paths. The original `prisma/client.ts` still has the pre-existing discrepancy, and its Git diff against HEAD shows one added leading blank line. The original branch, HEAD, index and ignored environment hashes stayed unchanged. The local migration rehearsals used separate synthetic databases and retained the deliberately flagged legacy stock difference.

## Executed checks

Before any application or dependency edits, the checkpoint verified and the 13 suites passed 70 of 70 tests. The final post-upgrade suite baseline passed 72 of 72, including the two new authorization tests. After the portal compatibility fix, `npm.cmd run test:customer-portal` passed again.

| Commands | Observed result |
| --- | --- |
| `npm.cmd ci --ignore-scripts --no-audit`, `npm.cmd audit --json`, `npm.cmd audit --omit=dev --json` | **PASSED.** Clean dependency install. Both web audits reported zero findings. `npm.cmd audit --json` in `mobile` also reported zero findings. |
| `npm.cmd test`, `npm.cmd run test:provider`, `npm.cmd run test:webhooks`, `npm.cmd run test:external-tabs` | **PASSED.** 14, 1, 5 and 4 tests. Includes local fixed OTP, owner-only Storage writes, business and warehouse denial, duplicate stock requests and webhook retry. |
| `npm.cmd run test:channels`, `npm.cmd run test:shopify`, `npm.cmd run test:edi`, `npm.cmd run test:automations` | **PASSED.** 6, 4, 6 and 6 tests. Automation ran with `SEED_AUTOMATION_TEST_DELIVERY=1`, with a sandbox receiver and Mailpit. |
| `npm.cmd run test:formulas`, `npm.cmd run test:packing-plans`, `npm.cmd run test:customer-portal` | **PASSED.** 5, 5 and 7 tests. Portal includes a mixed order through receipt, warehouse and supplier dispatch, invoice publication and signed fixture payment, with replay and balance checks. |
| `npm.cmd run test:staff-mobile`, `npm.cmd run test:native` | **PASSED.** 4 and 5 tests. Warehouse authorization, request replay, expired and revoked credentials, and privacy-safe fixture notifications. |
| `npx.cmd --no-install prisma validate`, `npm.cmd run db:verify`, `node scripts/readiness-migrations.cjs`, `npm.cmd run warehouse:audit` | **PASSED.** All 25 migrations replayed on both databases. The second deploy was a no-op and schema comparison found no drift. Verified hashes of the legacy columns in 17 populated tables. Reconciled 27 on hand, 7 reserved, 19 available, and five historical movements. The known test discrepancy was flagged. The enhancement backfill audit reported zero inconsistent or cross-business rows. |
| `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run build` | **PASSED.** Build on Next 15.5.29. The existing dashboard and businesses dynamic-render diagnostics and the Next lint deprecation notice remain. |
| `node scripts/readiness-http.cjs` | **PASSED.** Twelve requests verified public routes, private 401/404 statuses, and no private data in anonymous responses. |
| `node .workspace/security-profile-browser.cjs` | **PASSED.** Chrome and Mailpit verified the two-inbox confirmation, stayed on the old address after the first link, switched to the confirmed new address after the second, and rejected link replay. Auth and Storage record identities matched across the named sandbox restart before this test. |
| `node .workspace/final-qa-browser-local.cjs portal` | **PASSED** on the final build. Staff saved a customer address through the form, published both fixture invoices, and revoked an invitation. A customer enrolled through Mailpit, saw only their own sale and shipment, downloaded invoice `DOC-INV-000027`, received a 404 for the other invoice, saved a profile, and was denied staff administration. Changing the customer address revoked the old access. |
| `node .workspace/final-qa-browser-local.cjs warehouse`, `backorder`, `packing`, `pwa` | **PASSED.** Browser warehouse grant and direct URL denial, stock receipts and allocation, split packages and private PDF slips, and PWA install eligibility, retry, polling revocation and account isolation. |
| The 12 feature-specific Chrome runners listed below | **PASSED.** All 12 exited successfully using local Auth, fixture channels and local receivers. Shopify browser evidence covers its setup and permission screens. Shopify GraphQL behavior was exercised with fixture responses in the automated suite. |
| `node .workspace/native-http-smoke.cjs` | **PASSED.** Local OTP and scoped stock search worked. A foreign warehouse and a revoked device were denied. |
| In `mobile`, `npm.cmd run typecheck`, `npm.cmd run export:android`, `npm.cmd run export:ios` | **PASSED.** TypeScript and offline Metro exports produced Android and iOS bundles. Physical devices, compiled development builds, signing, and device notifications need separate verification. |
| `npm.cmd run workspace:verify` and `node scripts/workspace-baseline.cjs fingerprint` | **PASSED** against phase start. The preparation comparison returned exit 1 for the pre-existing `prisma/client.ts` discrepancy. |

The regression run caught a changed Zod message for a negative automation threshold. A specific minimum-threshold message restored clear feedback and the existing behavior. The initial new authorization test also expected the business-switch denial as a returned error where the action throws. Correcting the assertion preserved the action contract.

The auxiliary `node .workspace/browser-smoke.cjs` timed out waiting for automatic **Fixture Shop A** selection on a clean dashboard. The pre-phase server log `.workspace/local-web-20261205-191133-344.err.log` records the same **No business selected** dashboard error. The authenticated warehouse walkthrough passed when it selected the shop explicitly through the business menu.

Earlier portal browser attempts caught the saved-email transition and Profile navigation stalls. The final walkthrough used the original success-message, PDF, isolation and revocation assertions with the corrected portal forms and links.

The feature-specific Chrome commands, run from the enhancement root against the patched preview, were

```powershell
$preview = 'http://127.0.0.1:3000'
$features = 'dropship','documents','reporting','channels','shopify','edi','connections',
            'webhooks','external-tabs','formulas','packing-plans','automation'
foreach ($feature in $features) { node ".workspace/$feature-browser-smoke.cjs" $preview }
```

These tests used the local webhook receiver on port 55440 and HTTPS external-tab fixture on port 55441. The receiver processes started for the run were stopped afterward. Evidence is under `.workspace/security-hardening` and includes the checkpoint restore manifest, dependency audit JSON, suite outputs and browser logs.

## Manual checks

1. Sign in as an active test staff user. Open the user menu, choose **Account Settings**, then choose **Change email** next to **Email Address**. Enter a new sandbox address and click **Send confirmation**. The current email remains visible and **Change pending** appears.
2. Open the local Mailpit inbox at `http://127.0.0.1:55434`. Confirm from the current inbox and check that the change is still pending. Confirm from the new inbox, then open **Account settings** again or click **Refresh status**. Check the new address and **Verified** badge. Reopening the used confirmation link should leave the address unchanged. A phone-only account receives the first email confirmation at its new address.
3. Enter an invalid address in the change form. The input rejects it. As a disabled test user with an existing session, attempt to open a business or save account details. Confirm that the operation is refused and that the database records retain their prior values.
4. Sign out and visit `/inventory/export` and `/bills/documents/readiness-missing?download=pdf`. Check for a 401 response without a file. Sign into the portal as a fixture customer and revisit a different customer's invoice URL. Expect a 404.
5. Use the [manual feature checklist](manual-feature-tests.md) for the purchase receipt, allocation, packing, shipment, invoice and payment paths and the separate marketplace, PWA and mobile checks.

## Remaining release verification

| Area | Required staging verification |
| --- | --- |
| Hosted Supabase and web deployment | Set the canonical callback origin and both email confirmation settings. Verify two-inbox confirmation and Google's redirect on the hosted test tenant. Check private caching and forwarded cookies through the staging reverse proxy and CDN. Rehearse backup and restore of PostgreSQL, Auth, Storage and the connection keyring. |
| Payment and marketplace providers | Run Stripe test checkout and signed webhook acceptance. Install Shopify on a development store and verify its webhook, stock and fulfillment flows. Run EDI with partner-approved sample messages and transport when available. Earlier fixture-only and unimplemented connector scope is recorded in the [readiness report](readiness-report.md). |
| Native clients and PWA | Build and install on supported Android and iOS targets. Verify camera scan, PWA install, physical device notifications and revocation. Provision the required signing, store accounts and a dedicated Expo push project before any distribution testing. |
| Support window | Next.js 15 receives security updates through 31 January 2027. ESLint 9.39.5 is end of life. Plan a supported Next and lint tooling update before rolling out to production. [Next.js support](https://nextjs.org/support-policy) · [ESLint support](https://eslint.org/version-support/) |
