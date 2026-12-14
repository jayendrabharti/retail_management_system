# Developer setup

Run from the enhanced checkout. Use Node.js 22.19 or later in the Node 22 series, npm, PostgreSQL 17, and Docker Desktop. Use an isolated Supabase CLI `3.4.0` project and synthetic data. The Windows scripts can populate the ignored `.env` from the local service settings. [Local configuration example](../.env.example)

## First run on Windows

```powershell
npm.cmd ci
npx.cmd --no-install prisma generate
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-workspace-db.ps1
docker network inspect seed-retail-enhancement-local *> $null
if ($LASTEXITCODE -ne 0) {
  docker network create -o 'com.docker.network.bridge.host_binding_ipv4=127.0.0.1' seed-retail-enhancement-local
}
npx.cmd --yes supabase@3.4.0 start --network-id seed-retail-enhancement-local | Out-Null
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/configure-workspace-auth.ps1
npm.cmd run db:verify
npm.cmd run db:migrate
npm.cmd run fixture:auth
npm.cmd run dev:workspace
```

The app is `http://127.0.0.1:3000/login`. The native PostgreSQL workspace listens on port `55439`. Supabase Auth and Storage use `55431`, and Mailpit uses `55434`. The fixture identifies `seed_enhancement` and checks its database marker before writes. The fixed local OTP applies only to the isolated Auth configuration. [Fixture identities and setup details](feature-workspace.md#start-the-local-services)

## Regression and release checks

Open a second terminal in the checkout with the isolated services running. Finish the Auth and native tests before browser flows that share fixed OTP recipients. To enable the isolated mail and receiver case, configure the fixture once and close any existing receiver on port `55440`.

```powershell
node scripts/workspace-webhooks.cjs configure
$env:SEED_AUTOMATION_TEST_DELIVERY = '1'
npm.cmd run test:workspace
node scripts/readiness-migrations.cjs --backup
npm.cmd run lint
npm.cmd run build
npm.cmd run typecheck
npx.cmd --no-install prisma validate
```

Use `npm.cmd start -- --hostname 127.0.0.1` for the release-style local preview and probe it with `node scripts/readiness-http.cjs http://127.0.0.1:3000`. From `mobile/`, run `npm.cmd ci`, `npm.cmd run typecheck`, `npm.cmd run export:android`, and `npm.cmd run export:ios`. Signed device installation uses a development build and separate credentials. [Test results](TEST_RESULTS.md) · [Native setup](native-warehouse.md)

GitHub Actions provisions PostgreSQL and runs the suites that can use database and provider fixtures without Supabase Auth or Mailpit. Use the full workspace command above to verify the Auth, Storage, native enrollment and delivery scenarios. [Workflow](../.github/workflows/workspace-checks.yml)

Stop the app with Ctrl+C. Stop this checkout's isolated services with `npx.cmd --yes supabase@3.4.0 stop --project-id seed-retail-enhancement` and `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-workspace-db.ps1 -Stop`. The script keeps the isolated data for later testing.
