/* eslint-disable @typescript-eslint/no-require-imports -- Load the application modules only after registering the server TypeScript loader. */
const { setTimeout: wait } = require("node:timers/promises");
const { openWorkspaceDatabase } = require("./workspace-services.cjs");
const { registerServerTsRuntime } = require("./server-ts-runtime.cjs");

async function main() {
  const args = process.argv.slice(2);
  const once = args[0] === "--once";
  const businessId = args[2];
  if (args.length && !(once && (args.length === 1 || (args.length === 3 && args[1] === "--business" &&
    /^[A-Za-z0-9:_-]{1,160}$/.test(businessId))))) throw new Error("Use no arguments or --once [--business <id>]");
  const db = await openWorkspaceDatabase();
  let hooks;
  let stopping = false;
  process.once("SIGINT", () => { stopping = true; });
  process.once("SIGTERM", () => { stopping = true; });
  try {
    hooks = registerServerTsRuntime();
    const { ediFixtureEnabled } = require("../lib/edi/sources.ts");
    if (!ediFixtureEnabled()) throw new Error("Set the isolated EDI fixture flag");
    const { ediHandlers } = require("../lib/edi/worker.ts");
    const { runNextIntegrationJob } = require("../lib/integration-worker.ts");
    console.log("EDI worker is using the isolated local test mailbox.");
    let sweepAt = 0;
    while (!stopping) {
      try {
        if (Date.now() >= sweepAt) {
          await db.ediMessage.updateMany({ where: { businessId, raw: { not: null }, rawExpiresAt: { lte: new Date() } }, data: { raw: null } });
          sweepAt = Date.now() + 60_000;
        }
        if (!await runNextIntegrationJob(db, ediHandlers, businessId)) {
          if (once) break;
          await wait(1000);
        }
      } catch {
        if (once) throw new Error("Unable to finish the local EDI job run");
        console.error("EDI work remains in PostgreSQL. The worker will retry.");
        await wait(2000);
      }
    }
  } finally {
    hooks?.deregister();
    await db.$disconnect();
  }
}

main().catch(() => {
  console.error("EDI worker stopped. Verify the isolated database, migration, local Auth URL and SEED_EDI_TEST_ENABLED.");
  process.exitCode = 1;
});
