/* eslint-disable @typescript-eslint/no-require-imports -- Register the server TypeScript loader before loading application modules. */
const { setTimeout: wait } = require("node:timers/promises");
const { openWorkerDatabase } = require("./deployment.cjs");
const { registerServerTsRuntime } = require("./server-ts-runtime.cjs");

async function main() {
  const args = process.argv.slice(2);
  const once = args[0] === "--once";
  const businessId = args[2];
  if (args.length && !(once && (args.length === 1 || (args.length === 3 && args[1] === "--business" &&
    /^[A-Za-z0-9:_-]{1,160}$/.test(businessId))))) throw new Error("Use --once [--business <id>]");
  const { db, mode } = await openWorkerDatabase();
  const hooks = registerServerTsRuntime();
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const { enqueueDueAutomations, automationHandlers } = require("../lib/automation/worker.ts");
    const { runNextIntegrationJob } = require("../lib/integration-worker.ts");
    console.log(`Automation worker started in ${mode} mode.`);
    let nextScan = 0;
    while (!stopping) {
      try {
        if (Date.now() >= nextScan) {
          await enqueueDueAutomations(db, new Date(), businessId);
          nextScan = Date.now() + 1000;
        }
        if (!await runNextIntegrationJob(db, automationHandlers, businessId)) {
          if (once) break;
          await wait(1000);
        }
      } catch {
        if (once) throw new Error("The automation poll did not finish");
        console.error("Automation jobs remain recoverable in PostgreSQL.");
        await wait(2000);
      }
    }
  } finally {
    hooks.deregister();
    await db.$disconnect();
  }
}

main().catch(() => {
  console.error("Automation worker stopped. Check the worker environment and migrations.");
  process.exitCode = 1;
});
