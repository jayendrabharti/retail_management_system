const { setTimeout: wait } = require("node:timers/promises");
const { openWorkerDatabase } = require("./deployment.cjs");
const { registerServerTsRuntime } = require("./server-ts-runtime.cjs");

async function main() {
  const args = process.argv.slice(2);
  const once = args[0] === "--once";
  const businessId = args[2];
  if (args.length && !(once && (args.length === 1 ||
    (args.length === 3 && args[1] === "--business" && /^[A-Za-z0-9:_-]{1,120}$/.test(businessId))))) throw new Error();
  const { db, mode } = await openWorkerDatabase({ requireLocalAuth: true });
  let hooks;
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    hooks = registerServerTsRuntime();
    const { canUseCredentialVault } = require("../lib/connections/credential-vault.ts");
    if (!canUseCredentialVault()) throw new Error();
    const { runNextIntegrationJob } = require("../lib/integration-worker.ts");
    const { webhookHandlers } = require("../lib/webhooks/worker.ts");
    console.log(`Webhook worker started in ${mode} mode.`);
    while (!stopping) {
      try {
        const progressed = await runNextIntegrationJob(db, webhookHandlers, businessId);
        if (!progressed && once) break;
        if (!progressed) await wait(1000);
      } catch {
        if (once) throw new Error();
        console.error("Webhook worker could not finish a poll. Unfinished claims remain recoverable.");
        await wait(2000);
      }
    }
  } finally {
    hooks?.deregister();
    await db.$disconnect();
  }
}

main().catch(() => {
  console.error("Webhook worker stopped. Verify the worker environment, credential vault and migrations.");
  process.exitCode = 1;
});
