/* eslint-disable @typescript-eslint/no-require-imports -- Load the shared TypeScript queue runner. */
const { setTimeout: wait } = require("node:timers/promises");
const { openWorkerDatabase } = require("./deployment.cjs");
const { registerServerTsRuntime } = require("./server-ts-runtime.cjs");

async function main() {
  const args = process.argv.slice(2);
  const once = args[0] === "--once";
  if (args.length && !(once && args.length === 1)) throw new Error("Use --once or omit arguments.");
  const { db, mode } = await openWorkerDatabase();
  const hooks = registerServerTsRuntime();
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const { pushConfiguration } = require("../lib/native/push-config.ts");
    if (!pushConfiguration()) throw new Error("Configure the isolated Expo push project and its access token.");
    const { createNativePushHandlers } = require("../lib/native/push-worker.ts");
    const { runNextIntegrationJob } = require("../lib/integration-worker.ts");
    const handlers = createNativePushHandlers();
    console.log(`Native push worker started in ${mode} mode.`);
    while (!stopping) {
      try {
        const worked = await runNextIntegrationJob(db, handlers);
        if (once) break;
        if (!worked) await wait(1500);
      } catch {
        if (once) throw new Error("The native push poll did not finish.");
        console.error("Native push jobs remain recoverable in PostgreSQL.");
        await wait(2500);
      }
    }
  } finally { hooks.deregister(); await db.$disconnect(); }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "The native push worker stopped.");
  process.exitCode = 1;
});

