const { existsSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { createDatabaseClient } = require("../prisma/connection.cjs");

const root = path.resolve(__dirname, "..");
const envFile = path.join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const localAuthUrl = "http://127.0.0.1:55431";

function checkDatabaseUrls() {
  for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
    let url;
    try {
      url = new URL(process.env[name]);
    } catch {
      throw new Error(`${name} must point to the enhancement database`);
    }
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== "55439"
        || url.username !== "seed_workspace" || !url.password || url.pathname !== "/seed_enhancement"
        || url.search !== "?schema=public" || url.hash) {
      throw new Error(`${name} must point to 127.0.0.1:55439/seed_enhancement with schema=public`);
    }
  }
}

async function openWorkspaceDatabase() {
  checkDatabaseUrls();
  const db = createDatabaseClient(process.env.DATABASE_URL);
  const direct = createDatabaseClient(process.env.DIRECT_URL);
  try {
    for (const client of [db, direct]) {
      const [identity] = await client.$queryRaw`
        SELECT current_database() AS database, current_user AS username,
               current_setting('seed.workspace', true) AS marker
      `;
      if (identity.database !== "seed_enhancement" || identity.username !== "seed_workspace"
          || identity.marker !== "seed-enhancement-v1") {
        throw new Error("Enhancement database identity does not match");
      }
    }
    return db;
  } catch (error) {
    await db.$disconnect();
    throw error;
  } finally {
    await direct.$disconnect();
  }
}

async function verifyWorkspaceAuth() {
  if (process.env.NEXT_PUBLIC_SUPABASE_URL !== localAuthUrl ||
      !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY.startsWith("replace-with-") ||
      !process.env.SUPABASE_SECRET_ROLE_KEY ||
      process.env.SUPABASE_SECRET_ROLE_KEY.startsWith("replace-with-") ||
      process.env.GMAIL_USER || process.env.GMAIL_PASS) {
    throw new Error("Configure local Supabase URL and keys and leave Gmail credentials unset");
  }
  const response = await fetch(localAuthUrl + "/auth/v1/health", {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Local Supabase Auth health check failed");
}

async function main(command) {
  const db = await openWorkspaceDatabase();
  await db.$disconnect();
  console.log("Verified both Prisma connections against the enhancement database marker.");
  if (command === "verify") return;

  let file, args;
  if (command === "migrate") {
    file = require.resolve("prisma/build/index.js");
    args = ["migrate", "deploy"];
  } else if (command === "dev") {
    await verifyWorkspaceAuth();
    process.env.GMAIL_USER = "";
    process.env.GMAIL_PASS = "";
    file = require.resolve("next/dist/bin/next");
    args = ["dev", "--webpack", "--hostname", "127.0.0.1"];
  } else {
    throw new Error("Use verify, migrate or dev.");
  }
  const result = spawnSync(process.execPath, [file, ...args], { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (require.main === module) {
  main(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { checkDatabaseUrls, openWorkspaceDatabase, verifyWorkspaceAuth };
