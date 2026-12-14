# Staging and deployment preparation

**NOT APPROVED FOR DEPLOYMENT.** This review used isolated local services. Start with staging, synthetic data, a dedicated Supabase project, a dedicated PostgreSQL database, and provider test accounts. Record the hosted acceptance checks before moving to a pilot. [Readiness decision](production-readiness-report.md) · [Release gates](PRE_DEPLOYMENT_CHECKLIST.md)

## Build and start

1. Select hosting that can run the Next.js web process and supervised workers with separate credentials and network policies. The local checks used Node 22.19.0, npm 11.4.2, and Next.js 16.5.0 with webpack. Install Chromium on the web host if PDF downloads will be enabled. Keep staging and production on dedicated databases and Supabase projects.
2. Inject the settings in [the deployment environment example](../.env.deployment.example) with the hosting provider’s environment and secret settings. Keep the local `.env` and every test phone configuration in the enhancement workspace. Set `SEED_DEPLOYMENT_ENV` explicitly. Use the staging Supabase URL and its public project key at build and runtime. HTTPS origins must be canonical and match the trust boundaries for staff and the customer portal.
3. Configure PostgreSQL TLS with `sslmode=verify-full` and the hosting CA. Grant the web runtime and worker roles only the required operations. Give the migration role schema privileges during the approved window. Set the web `DATABASE_URL` to the runtime connection and `DIRECT_URL` to the migration connection. Set `SEED_WEB_DATABASE_NAME` and `SEED_WEB_DATABASE_ROLE` from the independently approved runtime destination. Use dedicated credentials for workers. Have the database administrator set `seed.deployment` at database level to the intended mode. Confirm the setting through both runtime and migration connections before applying migrations. [Supabase database connections](https://supabase.com/docs/guides/database/connecting-to-postgres)
4. Set the Supabase Site URL and allow-list exact `/auth/callback` and `/portal/auth` URLs. Enable **Confirm email** and **Secure email change**. Configure sandbox SMTP and SMS. Verify storage bucket names, accepted MIME types, and row-level write policies for owner-scoped images. Keep private bills and export files behind SEED’s authenticated routes. Verify forwarded HTTPS headers, cookies and cache settings at the reverse proxy. [Supabase redirect configuration](https://supabase.com/docs/guides/auth/redirect-urls)

From the configured deployment checkout, using the review-approved artifact and environment:

```powershell
npm.cmd ci --include=dev
npm.cmd run deploy:verify
npx.cmd --no-install prisma validate
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run build
# Run only at an approved deployment window against the named deployment database.
npx.cmd --no-install prisma migrate status
npx.cmd --no-install prisma migrate deploy
npm.cmd run start:deployment
```

`deploy:verify` checks configuration fields. `start:deployment` opens the runtime connection and confirms the actual database name, login role, and `seed.deployment` marker before starting Next.js. Keep fixture flags disabled and checkout gated until provider acceptance. Local previews use the [isolated workspace commands](feature-workspace.md#start-the-local-services).

## Hosted Auth, storage and proxy

Use the canonical application and portal HTTPS origins in Supabase redirect allowlists. Configure hosted OTP and email delivery through the project's approved SMS and SMTP providers. Test confirmation, expired sessions, logout, and customer email recovery. Scope Storage bucket and write policies to the actual visibility requirements. The local image-bucket migration supports synthetic public images. Documents and exports in the app use scope checks and private no-store headers. At the proxy, verify HTTPS redirects, no-store for authenticated responses, compatible frame policy for approved tabs, and rate limits on public authentication and callbacks. [Operations runbook](OPERATIONS_RUNBOOK.md)

## Worker and provider setup

Configure each worker process with its own runtime `DATABASE_URL`, `SEED_WORKER_DATABASE_NAME` and `SEED_WORKER_DATABASE_ROLE`. A database administrator sets the database-level `seed.deployment` setting to the exact mode, for example `staging` on the dedicated staging database. Confirm the value from a fresh connection using `current_setting('seed.deployment', true)`. The worker compares the actual current database and role with the configured expectations before loading any handlers. Keep workers in supervised processes and disable provider writes until acceptance succeeds.

| Workload | Command and provider requirements |
| --- | --- |
| Webhooks | `npm.cmd run worker:webhooks`. Configure the versioned connection keyring, supported HTTPS destination, and receiver signing secret. Approve the receiver and repeat timeout, duplicate and restart scenarios. |
| Shopify and channels | `npm.cmd run worker:channels`. Shopify requires credentials for a same-organization development store, approved scopes, and an exclusive business binding. [Shopify configuration](shopify.md) |
| Automation | `npm.cmd run worker:automations`. The worker evaluates the business timezone and due schedules. Verify rule outcomes and permission revocation. Local Mailpit actions require production SMTP work before real email delivery. |
| EDI | `npm.cmd run worker:edi` is the local fixture runner. A hosted partner transport, protocol and credentials require verified implementation and certification. [EDI scope](edi.md) |
| Stripe | Use a test merchant and test keys. Register the signed webhook at `/api/portal/stripe`. Keep `SEED_PORTAL_STRIPE_ACCEPT_NEW=0` until sandbox checkout and ledger checks are accepted. [Stripe setup](customer-portal.md#stripe-sandbox-setup-and-verification) |
| Native push | `npm.cmd run worker:native-push`. Provision a dedicated Expo push project, access token and signed development builds. Keep signing materials out of source. [Native setup](native-warehouse.md) |

## Monitoring, backup and recovery

- Probe `GET /api/health/live` for process health and `GET /api/health/ready` for bounded reads of the business, warehouse, integration queue, and portal payment tables. Both responses use no-store caching. Connectivity, missing tables, or missing read grants can make readiness return 503 while the process remains live. Check Prisma migration status before starting traffic. Use separate end-to-end probes for authentication and a real test workflow. Restrict probe traffic at the edge and alert on repeated 503s.
- Monitor web and worker exit status, route latency, queue depth by kind/status, oldest due job, repeated failures, stuck leases and database pool usage. Keep sensitive events, tokens, invoices, and customer content out of external logs. Configure alert owners and retention in the hosting platform. The local health endpoints do not cover external provider health.
- Rehearse backup and restore of PostgreSQL, Auth identities and settings, Storage content, worker leases, provider cursors, vault keys and payment references. Restore to an isolated target and compare ledger, inventory, orders and documents. Keep key material protected separately from backups.
- At cutover, pause stock writers, checkout, and outbound workers. Record current balances and provider references. Apply the reviewed migrations to the named database and run fixture acceptance. Resume workers individually. If a deployment fails, pause affected jobs and reconcile provider state before replaying the same stable operation IDs. Keep valid receipts and history. [Recovery procedure](readiness-guide.md#backup-cutover-and-recovery)
