const { spawnSync } = require("node:child_process");
const { createDatabaseClient } = require("../prisma/connection.cjs");
const { openWorkspaceDatabase, verifyWorkspaceAuth } = require("./workspace-services.cjs");

const fixtureFlags = [
  "SEED_LOCAL_TEST_CONNECTIONS", "SEED_EXTERNAL_TAB_LOCAL_FIXTURE", "SEED_EDI_TEST_ENABLED",
  "SEED_WEBHOOK_LOCAL_RECEIVER", "SEED_WEBHOOK_LOCAL_MAIL", "SEED_AUTOMATION_TEST_DELIVERY",
];

function httpsOrigin(env, name) {
  try {
    const url = new URL(env[name]);
    if (url.protocol !== "https:" || url.origin !== env[name] || isLoopback(url.hostname)) throw new Error();
    return url;
  } catch {
    throw new Error(`${name} must be a non-loopback HTTPS origin`);
  }
}

function isLoopback(hostname) {
  return hostname === "localhost" || hostname.endsWith(".localhost")
    || hostname.startsWith("127.") || hostname === "[::1]" || hostname === "0.0.0.0";
}

function deployedEnvironment(env = process.env) {
  const mode = env.SEED_DEPLOYMENT_ENV;
  if (mode !== "staging" && mode !== "production") throw new Error("Set SEED_DEPLOYMENT_ENV to staging or production");
  for (const flag of fixtureFlags) {
    if (env[flag] && env[flag] !== "0") throw new Error(`Disable ${flag} for deployment`);
  }
  if (mode === "staging" && (env.SEED_PORTAL_STRIPE_MODE === "live" || /^(sk|rk)_live_/.test(env.SEED_PORTAL_STRIPE_SECRET_KEY ?? ""))) {
    throw new Error("Use a Stripe test account in staging");
  }
  for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
    try {
      const url = new URL(env[name]);
      if (url.protocol !== "postgresql:" || !url.username || !url.password || url.pathname.length <= 1
          || isLoopback(url.hostname) || url.searchParams.get("sslmode") !== "verify-full") throw new Error();
    } catch {
      throw new Error(`${name} must identify a remote PostgreSQL database using sslmode=verify-full`);
    }
  }
  httpsOrigin(env, "NEXT_PUBLIC_SUPABASE_URL");
  httpsOrigin(env, "SEED_APP_ORIGIN");
  httpsOrigin(env, "SEED_PORTAL_ORIGIN");
  if (!env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY.startsWith("replace-with-")) {
    throw new Error("Configure the environment's public Supabase key");
  }
  return mode;
}

function assertWorkerIdentity(env, mode, identity) {
  if (!env.SEED_WORKER_DATABASE_NAME || !env.SEED_WORKER_DATABASE_ROLE ||
      identity?.name !== env.SEED_WORKER_DATABASE_NAME || identity?.role !== env.SEED_WORKER_DATABASE_ROLE ||
      identity?.mode !== mode) {
    throw new Error("Worker database name, login role, or deployment marker does not match");
  }
}

function webDatabaseExpectation(env) {
  if (!env.SEED_WEB_DATABASE_NAME || !env.SEED_WEB_DATABASE_ROLE) {
    throw new Error("Configure the expected web database name and role");
  }
  return { name: env.SEED_WEB_DATABASE_NAME, role: env.SEED_WEB_DATABASE_ROLE };
}

async function verifyWebDatabase(mode, env = process.env) {
  const expected = webDatabaseExpectation(env);
  const db = createDatabaseClient(env.DATABASE_URL);
  try {
    const [identity] = await db.$queryRaw`
      SELECT current_database() AS name, current_user AS role,
             current_setting('seed.deployment', true) AS mode
    `;
    if (identity?.mode !== mode || identity.name !== expected.name || identity.role !== expected.role) throw new Error();
  } catch {
    throw new Error("Deployment web server could not verify its database identity");
  } finally {
    await db.$disconnect();
  }
}

async function openWorkerDatabase({ requireLocalAuth = false } = {}) {
  const mode = process.env.SEED_DEPLOYMENT_ENV;
  if (!mode || mode === "local") {
    if (requireLocalAuth) await verifyWorkspaceAuth();
    return { db: await openWorkspaceDatabase(), mode: "local" };
  }
  deployedEnvironment();
  if (!process.env.SEED_WORKER_DATABASE_NAME || !process.env.SEED_WORKER_DATABASE_ROLE) {
    throw new Error("Configure the expected worker database name and role");
  }
  const db = createDatabaseClient(process.env.DATABASE_URL);
  try {
    const [identity] = await db.$queryRaw`
      SELECT current_database() AS name, current_user AS role,
             current_setting('seed.deployment', true) AS mode
    `;
    assertWorkerIdentity(process.env, mode, identity);
    return { db, mode };
  } catch {
    await db.$disconnect();
    throw new Error("Deployment worker could not verify its database identity");
  }
}

async function main(command, args) {
  if (command !== "verify" && command !== "start") throw new Error("Use verify or start");
  const mode = deployedEnvironment();
  webDatabaseExpectation(process.env);
  console.log(`Checked ${mode} environment configuration.`);
  if (command === "verify") return;
  await verifyWebDatabase(mode);
  const result = spawnSync(process.execPath, [require.resolve("next/dist/bin/next"), "start", ...args], {
    stdio: "inherit",
  });
  if (result.error) throw new Error("The web server could not start");
  process.exitCode = result.status ?? 1;
}

if (require.main === module) {
  main(process.argv[2], process.argv.slice(3)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { deployedEnvironment, assertWorkerIdentity, openWorkerDatabase, verifyWebDatabase };
