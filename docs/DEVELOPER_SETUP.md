# SEED developer setup

Use Node.js 22.19 or later in the 22 series, npm, Git, Docker Engine or Docker Desktop, PostgreSQL 17 tools for dump and restore, and a supported browser. The branch includes the enhanced code, 25 migrations, and the documentation package. Hosted service access is unnecessary for the isolated regression.

## Get the code

```bash
git clone https://github.com/jayendrabharti/retail_management_system.git
cd retail_management_system
git switch --track origin/feature/seed-complete-enhancements
```

Use an ignored `.env` in the checkout. [Environment reference](ENVIRONMENT_REFERENCE.md) · [Example](../.env.example)

## Windows PowerShell

Install dependencies and prepare the isolated services. The PostgreSQL script creates a loopback test database under the isolated workspace and writes configuration only if the file is absent. The Auth configuration script updates the isolated Supabase settings in that local file.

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
```

**The next two commands write application data.** Run them after the verifier confirms database `seed_enhancement` on loopback port `55439`, role `seed_workspace`, and marker `seed-enhancement-v1`. Use only the isolated Auth project on port `55431`.

```powershell
npm.cmd run db:migrate
npm.cmd run fixture:auth
npm.cmd run dev:workspace
```

## Linux and macOS

Use the same npm scripts without the `.cmd` suffix. The native Windows database helper requires PowerShell and a Windows PostgreSQL installation. On Linux or macOS use a disposable PostgreSQL 17 container. The steps assume port `55439` is free and the name `seed-dev-postgres` is unused. Run outside shell tracing.

```bash
npm ci
npx --no-install prisma generate
export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
docker run -d --name seed-dev-postgres -p 127.0.0.1:55439:5432 \
  -e POSTGRES_USER=seed_workspace -e POSTGRES_DB=seed_enhancement \
  -e POSTGRES_PASSWORD postgres:17
docker exec seed-dev-postgres pg_isready -h 127.0.0.1 -U seed_workspace -d seed_enhancement
```

Wait for `pg_isready` to report that it accepts connections. Before the next command, confirm the disposable container name and loopback binding. It writes a marker to the development database.

```bash
docker exec seed-dev-postgres psql -v ON_ERROR_STOP=1 -U seed_workspace \
  -d seed_enhancement -c "ALTER DATABASE seed_enhancement SET seed.workspace = 'seed-enhancement-v1'"
export DATABASE_URL="postgresql://seed_workspace:$POSTGRES_PASSWORD@127.0.0.1:55439/seed_enhancement?schema=public"
export DIRECT_URL="$DATABASE_URL"
docker network inspect seed-retail-enhancement-local >/dev/null 2>&1 || \
  docker network create -o com.docker.network.bridge.host_binding_ipv4=127.0.0.1 seed-retail-enhancement-local
npx --yes supabase@3.4.0 start --network-id seed-retail-enhancement-local
```

Copy the local URL and keys from Supabase CLI status into the matching ignored settings. Export the same variables in any additional test shell. Store `DATABASE_URL` and `DIRECT_URL` in the ignored `.env` if you need them across shells. Run `npm run db:verify` before the database-writing commands `npm run db:migrate` and `npm run fixture:auth`. Start with `npm run dev:workspace`. The Docker database path was exercised in the Windows review, and Linux/macOS hosts remain an environment acceptance item.

## Test and start workers

Open `http://127.0.0.1:3000/login`. The fixture guide lists owner and employee OTP accounts. Keep ports `55440` and `55441` free unless intentionally running the corresponding isolated receiver. Use a second terminal for workers and the tests. [Fixture guide](feature-workspace.md#start-the-local-services)

```powershell
node scripts/workspace-webhooks.cjs configure
$env:SEED_AUTOMATION_TEST_DELIVERY = '1'
npm.cmd run test:workspace
npm.cmd run lint
npm.cmd run build
npm.cmd run typecheck
npx.cmd --no-install prisma validate
```

The migration rehearsal creates separate throwaway databases. Verify the local database again before running `node scripts/readiness-migrations.cjs --backup`. For POSIX shells use `export SEED_AUTOMATION_TEST_DELIVERY=1` before the equivalent `npm` command. The full suite uses shared fixed OTPs, so finish the suite before running interactive OTP flows.

Start required workers in separate terminals using `npm run worker:webhooks`, `npm run worker:channels` or `npm run worker:automations`. The local EDI worker uses `SEED_EDI_TEST_ENABLED=1` and `npm run worker:edi`. Native push requires a configured test project. GitHub Actions runs the PostgreSQL fixture subset. [Operations runbook](OPERATIONS_RUNBOOK.md) · [QA report](QA_REPORT.md)

## Check the browser and stop services

Open Inventory and Billing as an owner. Check scoped warehouse access with a staff account, test the staff lookup at mobile width, and use an invited account to inspect an explicitly published customer document. For the optimized build, start `npm run start -- --hostname 127.0.0.1` and run `node scripts/readiness-http.cjs http://127.0.0.1:3000`. Stop the preview and workers with Ctrl+C. Stop your own Docker container with `docker stop seed-dev-postgres` or run the Windows helper with `-Stop`. Stop the isolated Supabase project with `npx --yes supabase@3.4.0 stop --project-id seed-retail-enhancement`.

For mobile, install dependencies in `mobile/` and run `npm run typecheck`, `npm run export:android` and `npm run export:ios`. Device enrolment and signed installations have a separate setup. [Mobile setup](native-warehouse.md)
