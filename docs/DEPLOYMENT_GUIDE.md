# SEED deployment guide

**NOT APPROVED FOR DEPLOYMENT.** This manual describes the intended staging and production procedure. Hosting selection and hosted acceptance remain open. Start with dedicated staging services, synthetic data and provider test accounts. [Release gates](REMAINING_DEPLOYMENT_TASKS.md)

## 1. Choose and provision the platform

Select a platform that can run a long-lived Next.js process plus independently supervised workers, with predictable PostgreSQL connections, health probes, HTTPS, outbound network rules and secret injection. Use Node.js 22.19 or later in the 22 series and the repository lockfile. Provision separate PostgreSQL databases and Supabase projects for staging and production. The review used PostgreSQL 17. The platform must also support backup restore to an isolated target, log retention, alert ownership and runtime rollback to a previous artifact.

| Component | Service responsibility |
| --- | --- |
| Next.js web | Serve authenticated web, portal, native APIs, health endpoints and private downloads. Install Chromium when document PDFs are enabled. |
| PostgreSQL and Prisma | Persist tenant, warehouse, finance and queue state. Provide separate login roles for web, workers and migration. |
| Supabase | Staff Auth, verified customer flows and Storage for approved public images. Provision hosted SMS and SMTP, exact redirect URLs and bucket policies. |
| Workers and schedules | Run as supervised processes. Automation polls due schedules in the business timezone. Webhooks, channels and native push use PostgreSQL job state. |
| External providers | Use dedicated test credentials for enabled features. Approve network destinations and webhooks. Set payment creation to disabled until sandbox acceptance. |
| Edge and operations | Canonical DNS and TLS, private cache behavior, request limits on public endpoints, metrics, alerts and off-host validated backups. |

## 2. Inject configuration

Use the [complete environment reference](ENVIRONMENT_REFERENCE.md) and [deployment example](../.env.deployment.example). Each setting has a purpose, secret classification, source and verification method. Inject secret values in the host's secret manager. Build with the intended `NEXT_PUBLIC_SUPABASE_URL` and browser-safe key. Use canonical HTTPS origins for `SEED_APP_ORIGIN` and `SEED_PORTAL_ORIGIN`. Keep local fixture flags disabled.

Give the web and worker roles only the required application operations. Enable PostgreSQL TLS with `sslmode=verify-full` and the platform CA. Use the runtime login in `DATABASE_URL` and the dedicated migration login in `DIRECT_URL`. Confirm the database name, role and database-level `seed.deployment` before migration. The staging marker is `staging`, and production uses `production`. From a fresh connection inspect:

```sql
SELECT current_database(), current_user, current_setting('seed.deployment', true);
```

Confirm the expected web/worker names and roles independently of the connection strings. [Supabase connection options](https://supabase.com/docs/guides/database/connecting-to-postgres)

## 3. Configure Supabase and HTTPS

1. Set the Supabase Site URL and allow-list the exact HTTPS URLs for `/auth/callback` and `/portal/auth`. Verify staff phone OTP and customer email confirmation using sandbox SMS and SMTP before enabling real delivery.
2. Enable email confirmation and secure email changes. Use approved auth providers for the agreed routes. The reviewed staff and portal flows rely on OTP or verified email, and external connector OAuth is a separate binding mechanism.
3. Review `avatars` and `images` policies against the required visibility. The local migration creates public reads and owner-scoped writes for synthetic images. Verify allowed MIME types, object scope and write permissions on hosted Storage. Customer invoices and exports use SEED's authenticated routes.
4. Configure canonical DNS, TLS renewal and HTTP redirects. Check actual forwarded HTTPS behavior, cookie scope, private cache headers, compatible frame policies and rate limits for Auth and public callbacks. [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) · [Storage access control](https://supabase.com/docs/guides/storage/security/access-control)

## 4. Rehearse the database release

1. Record the reviewed Git SHA and migration filenames. Ensure migrated test environments show all intended migrations and an empty schema diff.
2. Take a provider snapshot or logical PostgreSQL dump. Securely back up Auth configuration and accounts, Storage content and the versioned keyring using the approved managed procedures.
3. Restore to a fresh isolated target. Compare table and row fingerprints, inventory counters and movement history, account balances, provider references and representative private downloads.
4. Reconcile historical exceptions and agree on the change window. For legacy imports verify opening stock, receivables, payables, payment-term assignments and ledger source links. Record the plan for interrupted manual journals and partial payments.
5. Pause stock writers, payment creation and relevant workers during the approved migration window. Preserve event, lease and settlement history. Use the narrowly scoped migration login against the explicitly verified target. [Prisma migration guidance](https://www.prisma.io/docs/orm/prisma-migrate/workflows/development-and-production)

## 5. Build, migrate and start

The commands are project entry points verified locally. Run the migration section only after the environment owner confirms the approved staging or production target and a recoverable backup.

```bash
npm ci --include=dev
npm run deploy:verify
npx --no-install prisma validate
npm run lint
npm run build
npm run typecheck
```

**Database write follows.** Confirm the target and the migration identity against the release record before execution. Staging acceptance precedes any production change window.

```bash
npx --no-install prisma migrate status
npx --no-install prisma migrate deploy
npm run start:deployment
```

`deploy:verify` validates configuration. `start:deployment` verifies the connected runtime database, role and environment marker before starting Next.js. Use a built artifact tied to the reviewed SHA. Keep provider writes disabled until their acceptance tests pass. The readiness endpoint responds to bounded queries against the application schema. Liveness independently checks that the process responds.

## 6. Start only the agreed workers and providers

| Integration | Setup and verification |
| --- | --- |
| Webhooks | `npm run worker:webhooks`. Provision the versioned keyring and an approved HTTPS destination. Verify signed delivery, timeout handling, replay and receiver reconciliation. [Webhooks](webhooks.md) |
| Shopify and channels | `npm run worker:channels`. Bind an authorized development store with approved scopes and a single business. Verify catalog mapping, stock writes, fulfillment and replay. [Shopify](shopify.md) |
| WooCommerce and Amazon | The repository has no adapters. Agree data contracts and build the required adapter before enabling either. |
| EDI | `npm run worker:edi` is the fixture worker. Supply partner standards, versioned maps, secure transport and certification as new acceptance work. [EDI](edi.md) |
| Automation and email | `npm run worker:automations`. Confirm due rules and timezones. Supabase SMTP covers Auth email. Current Mailpit automation delivery is a fixture and real operational notification delivery requires acceptance. [Automation](automations.md) |
| Stripe | Provision a dedicated sandbox merchant and matching signing secret for `/api/portal/stripe`. Verify settlement, refund events, retries and ledger entries with sandbox keys before enabling checkout. [Portal payments](customer-portal.md#stripe-sandbox-setup-and-verification) |
| Expo push | `npm run worker:native-push`. Validate Expo project credentials, Android/iOS signing, delivery receipts and revoked devices on real hardware. [Mobile setup](native-warehouse.md) |

## 7. Accept staging after deployment

- Confirm startup identity, liveness, readiness and expected logs. Exercise both public routes and authenticated flows at the actual HTTPS origin.
- Check an owner, restricted employee, invited customer and revoked device. Verify direct private URLs and downloads across roles.
- Run a purchase and stock receipt, a split/backordered sale, a dispatch and an invoice. Reconcile the stock movements, supplier payable and exact customer receipt.
- Verify provider writes only in dedicated test accounts. Retry a known event and restart one worker. Compare provider state and the persisted operation ID before releasing queued work.
- Verify email confirmation and revocation, backup and restore, physical workflows, alerts, capacity and accessibility for the rollout scope.

## 8. Recover and maintain

Drain or pause affected writes first. Preserve deployment SHA, migration state, queue state, and provider references. Roll back to a previous compatible web or worker artifact only after checking schema and data compatibility. Reverting code leaves applied migrations in place. Restore databases and provider-related state to a separate target when recovery requires restoration. Reconcile operations after the backup before routing traffic. For integration failures, verify what the provider committed before replaying the existing request identity.

Alert on repeated readiness failures, request and worker errors, oldest due job, stale leases, backup age and pool saturation. Keep sensitive records outside external logs, rotate secrets with overlap where required, and validate updates through the same build, isolation and release gates. [Operations runbook](OPERATIONS_RUNBOOK.md)
