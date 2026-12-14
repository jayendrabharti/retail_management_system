# SEED environment reference

Local development uses ignored `.env` values for the disposable PostgreSQL and Supabase services. Inject staging and production values through the host and its secret manager. Use the canonical public URL and Supabase public project key at both build and runtime. A flag set for an optional feature does not prove it is approved. [Local example](../.env.example) · [Deployment example](../.env.deployment.example)

## Required web and database settings

| Variable | Requirement | Sensitive | Source and check |
| --- | --- | --- | --- |
| `DATABASE_URL` | Required in all environments | Yes | Runtime or worker-role PostgreSQL connection. Check local identity with `npm run db:verify`. Hosted roles use TLS and runtime identity guards. |
| `DIRECT_URL` | Required by workspace/deployment guards | Yes | Independently provisioned migration connection. Compare database and marker before migration. |
| `NEXT_PUBLIC_SUPABASE_URL` | Required for Auth and Storage | Public | Local CLI or hosted project URL. Verify auth callback and public image access in the chosen environment. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Required for Auth and Storage | Public project key | Use the project’s browser-safe key. Verify login and Storage policy with an ordinary account. |
| `SUPABASE_SECRET_ROLE_KEY` | Required by local Auth fixtures and local alerts | Yes | Isolated CLI service role. Confirm with `npm run fixture:auth`. Hosted web preflight does not require this key. |
| `SEED_DEPLOYMENT_ENV` | Required for guarded hosted start | No | `staging` or `production`. Local may use `local`. Compare to database `seed.deployment`. |
| `SEED_WEB_DATABASE_NAME`, `SEED_WEB_DATABASE_ROLE` | Required for hosted web start | Internal identifier | Approved runtime target and login role. Compare to PostgreSQL identity from a new connection. |
| `SEED_WORKER_DATABASE_NAME`, `SEED_WORKER_DATABASE_ROLE` | Required for each hosted worker | Internal identifier | Same checks using that worker’s dedicated login. |
| `SEED_APP_ORIGIN`, `SEED_PORTAL_ORIGIN` | Required for hosted start | Public | Exact canonical HTTPS origins without a path. Approve the actual callback URLs in Supabase and verify sign-in. |
| `DOCUMENT_CHROME_PATH` | Optional for PDF rendering | Internal path | Installed Chrome or Chromium executable. Verify a permitted document PDF and a denied one. |

Example hosts and placeholders:

```dotenv
SEED_DEPLOYMENT_ENV=staging
DATABASE_URL=postgresql://seed_app:REPLACE_ME@db.example.invalid:5432/seed?sslmode=verify-full
DIRECT_URL=postgresql://seed_migrator:REPLACE_ME@db.example.invalid:5432/seed?sslmode=verify-full
SEED_WEB_DATABASE_NAME=seed
SEED_WEB_DATABASE_ROLE=seed_app
NEXT_PUBLIC_SUPABASE_URL=https://your-staging-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=REPLACE_WITH_PUBLIC_KEY
SEED_APP_ORIGIN=https://seed-stage.example.invalid
SEED_PORTAL_ORIGIN=https://seed-stage.example.invalid
```

## Optional provider and device settings

| Variables | When needed | Sensitive | Source and acceptance |
| --- | --- | --- | --- |
| `SEED_CONNECTION_KEYS`, `SEED_CONNECTION_ACTIVE_KEY` | Encrypted connection or webhook credential storage | Keyring yes, key ID internal | Securely generated 32-byte base64 keys by ID. Retain prior keys during rotation. Verify encryption, old-key recovery and a new authorized binding. |
| `SEED_EXTERNAL_TAB_ORIGINS`, `SEED_EXTERNAL_TAB_EMBED_ORIGINS` | Approved web tabs | No | Comma-separated exact approved HTTPS origins. Verify link and embed policies and disabled access. |
| `SEED_SHOPIFY_CLIENT_ID`, `SEED_SHOPIFY_CLIENT_SECRET`, `SEED_SHOPIFY_SHOPS` | Shopify development-store adapter | Client secret yes, bindings internal | Authorized app registration and JSON map of business IDs to approved stores. Verify development-store scopes and writes. |
| `SEED_PORTAL_STRIPE_BUSINESS_ID`, `SEED_PORTAL_STRIPE_MODE`, `SEED_PORTAL_STRIPE_ACCEPT_NEW` | Stripe checkout scope and enablement | Business ID internal | Configure business binding and `test` mode in staging. Set acceptance to `0` until reconciliation succeeds. |
| `SEED_PORTAL_STRIPE_SECRET_KEY`, `SEED_PORTAL_STRIPE_WEBHOOK_SECRET` | Stripe requests and signed events | Yes | Dedicated Stripe account and endpoint settings. Verify signed callbacks, capture, refunds and replay on the test merchant. |
| `SEED_NATIVE_ENABLED`, `SEED_NATIVE_PUSH_PROJECT_ID`, `SEED_NATIVE_PUSH_ACCESS_TOKEN` | Enable native API and optional push | Token yes, project ID internal | Expo configuration. Verify revocation, device enrollment and real test deliveries. Explicitly set enablement to `0` when outside scope. |
| `EXPO_PUBLIC_SEED_API_URL`, `EXPO_PUBLIC_EXPO_PROJECT_ID`, `SEED_MOBILE_LOCAL_BUILD`, `SEED_ANDROID_GOOGLE_SERVICES_FILE` | Expo client builds | Public origin and ID. Keep native config files private in the build pipeline. | Match the approved API origin and Expo project. Only local builds use the local flag. Verify installed signed Android/iOS builds. |

## Local-only fixtures and tools

| Variables | Use and verification |
| --- | --- |
| `SEED_LOCAL_TEST_CONNECTIONS`, `SEED_LOCAL_CONNECTION_SIGNING_KEY`, `SEED_CONNECTION_ORIGIN` | Local provider fixture and callback binding. The signing key is sensitive and separate from the vault. Leave the fixture disabled in hosted environments. |
| `SEED_WEBHOOK_LOCAL_RECEIVER`, `SEED_WEBHOOK_LOCAL_MAIL`, `SEED_WEBHOOK_RECEIVER_SECRET` | Isolated receiver and Mailpit. The receiver secret is sensitive. The receiver script uses it to verify signatures. |
| `SEED_EXTERNAL_TAB_LOCAL_FIXTURE`, `SEED_EXTERNAL_TAB_OPENSSL` | Local HTTPS tab fixture and optional path to OpenSSL. Disable it after tests. |
| `SEED_EDI_TEST_ENABLED`, `SEED_AUTOMATION_TEST_DELIVERY` | Local EDI mailbox and isolated automation delivery test. Hosting guards reject enabled fixture flags. |
| `SEED_PG_BIN`, `NEXT_TELEMETRY_DISABLED`, `NODE_ENV` | PostgreSQL binary path for rehearsal, Next telemetry preference and tooling runtime mode. Use the framework or service supervisor defaults where appropriate. |
| `GMAIL_USER`, `GMAIL_PASS` | Keep blank in the isolated enhancement setup. These values are not a hosted mail configuration plan. Use approved Supabase SMTP for Auth and separately accept application delivery in scope. |

[Developer setup](DEVELOPER_SETUP.md) · [Deployment guide](DEPLOYMENT_GUIDE.md)
