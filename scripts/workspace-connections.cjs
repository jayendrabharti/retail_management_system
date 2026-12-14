const { randomBytes, randomUUID } = require("node:crypto");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { openWorkspaceDatabase, verifyWorkspaceAuth } = require("./workspace-services.cjs");

const root = path.resolve(__dirname, "..");
const newKey = () => randomBytes(32).toString("base64");
const keyIdPattern = /^[a-zA-Z0-9._-]{1,40}$/;

function settings() {
  const command = process.argv[2];
  const requested = command === "rotate-key" ? process.argv[3] : undefined;
  if (command === "rotate-key" && !keyIdPattern.test(requested ?? "")) throw new Error("Supply a new key ID, such as local-v2.");
  const envPath = path.join(root, ".env");
  const old = readFileSync(envPath, "utf8");
  const active = process.env.SEED_CONNECTION_ACTIVE_KEY || "local-v1";
  const entries = new Map(Object.entries(JSON.parse(process.env.SEED_CONNECTION_KEYS || "{}")));
  if (!entries.has(active) && entries.size) throw new Error("The active key is missing from the existing keyring.");
  if (requested && entries.has(requested) && active !== requested) throw new Error("Use a previously unused key ID.");
  if (!entries.has(active)) entries.set(active, newKey());
  if (requested && !entries.has(requested)) entries.set(requested, newKey());
  const origin = new URL(process.argv[command === "rotate-key" ? 4 : 3] || process.env.SEED_CONNECTION_ORIGIN || "http://127.0.0.1:3000");
  if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || origin.pathname !== "/" || origin.search || origin.hash || origin.username || origin.password) {
    throw new Error("Provide the loopback app origin, such as http://127.0.0.1:3000.");
  }
  const values = {
    SEED_CONNECTION_KEYS: `'${JSON.stringify(Object.fromEntries(entries))}'`,
    SEED_CONNECTION_ACTIVE_KEY: requested || active,
    SEED_LOCAL_CONNECTION_SIGNING_KEY: process.env.SEED_LOCAL_CONNECTION_SIGNING_KEY || newKey(),
    SEED_LOCAL_TEST_CONNECTIONS: "1",
    SEED_CONNECTION_ORIGIN: origin.origin,
  };
  const lines = old.split(/\r?\n/).filter((line) => !Object.hasOwn(values, line.split("=")[0].trim()));
  writeFileSync(envPath, `${lines.join("\n").trimEnd()}\n\n${Object.entries(values).map(([name, value]) => `${name}=${value}`).join("\n")}\n`, { mode: 0o600 });
  console.log("Saved local connection settings in the enhancement .env. Restart the app to load them.");
}

async function mint(db) {
  const [businessId, account] = process.argv.slice(3);
  if (!businessId || !/^[a-zA-Z0-9:_-]{1,160}$/.test(businessId) || !/^[a-z][a-z0-9-]{2,39}$/.test(account ?? "")) {
    throw new Error("Use mint <business-id> <account-slug>, for example mint demo-local-auth-business-a sample-api.");
  }
  const business = await db.business.findFirst({ where: { id: businessId, isActive: true }, select: { id: true } });
  if (!business) throw new Error("The local business was not found.");
  const { decodeConnectionKey, mintFixtureCredential } = await import("../lib/connections/fixture-credential.mjs");
  const key = decodeConnectionKey(process.env.SEED_LOCAL_CONNECTION_SIGNING_KEY);
  if (!key || process.env.SEED_LOCAL_TEST_CONNECTIONS !== "1") throw new Error("Configure the local adapter first.");
  const token = mintFixtureCredential(key, { kind: "api", account, businessId, expiresAt: Date.now() + 7 * 24 * 60 * 60_000 });
  const directory = path.join(root, ".workspace", "connection-fixtures");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, `${account}-${randomUUID()}.txt`);
  writeFileSync(file, `${token}\n`, { mode: 0o600, flag: "wx" });
  console.log(`Saved the local API key in ${path.relative(root, file)}.`);
}

async function main() {
  const db = await openWorkspaceDatabase();
  try {
    await verifyWorkspaceAuth();
    if (process.argv[2] === "mint") await mint(db);
    else if (["configure", "rotate-key"].includes(process.argv[2])) settings();
    else throw new Error("Use configure, mint, or rotate-key.");
  } finally { await db.$disconnect(); }
}
main().catch(() => {
  console.error("Local connection setup failed. Verify the workspace database, local Auth, command arguments, and server settings.");
  process.exitCode = 1;
});
