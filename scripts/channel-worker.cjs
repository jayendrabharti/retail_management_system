const { setTimeout: wait } = require("node:timers/promises");
const { openWorkerDatabase } = require("./deployment.cjs");
const { registerServerTsRuntime } = require("./server-ts-runtime.cjs");

async function main() {
  const args = process.argv.slice(2);
  const once = args[0] === "--once";
  const businessId = args[2];
  if (args.length && !(once && (args.length === 1 ||
    (args.length === 3 && args[1] === "--business" && /^[A-Za-z0-9:_-]{1,160}$/.test(businessId))))) {
    throw new Error("Use no arguments or --once [--business <id>]");
  }
  const { db, mode } = await openWorkerDatabase({ requireLocalAuth: true });
  let hooks;
  let stopping = false;
  process.once("SIGINT", () => { stopping = true; });
  process.once("SIGTERM", () => { stopping = true; });
  try {
    hooks = registerServerTsRuntime();
    const { processChannelInbox } = require("../lib/channels/inbox.ts");
    const { reconcileChannelInventory, channelPublicationHandlers } = require("../lib/channels/publications.ts");
    const { runNextIntegrationJob } = require("../lib/integration-worker.ts");
    const { ChannelError } = require("../lib/channels/access.ts");
    const { pollShopifyChannel } = require("../lib/shopify/sync.ts");
    console.log(`Channel worker started in ${mode} mode. Shopify remains restricted to configured development stores.`);
    let lastScan = 0;
    let lastShopifyScan = 0;
    while (!stopping) {
      try {
        const entries = await db.channelInbox.findMany({
          where: { businessId, status: "PENDING", channel: { queue: { paused: false },
            OR: [...(mode === "local" ? [{ connectionId: null }] : []),
              { shopifySync: { isNot: null }, connection: { status: "ACTIVE" } }],
          } },
          take: 25, orderBy: { receivedAt: "asc" }, select: { businessId: true, channelId: true, id: true },
        });
        for (const row of entries) await processChannelInbox(db, row.businessId, row.channelId, row.id);
        if (mode === "local" && Date.now() - lastScan >= 15_000) {
          lastScan = Date.now();
          const candidates = await db.salesChannel.findMany({
            where: { businessId, connectionId: null, queue: { paused: false, business: { isActive: true } },
              ...(once ? {} : { OR: [{ reconciledAt: null }, { reconciledAt: { lte: new Date(lastScan - 15_000) } }] }) },
            orderBy: [{ reconciledAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
            select: { id: true, businessId: true },
          });
          for (const row of candidates) {
            try { await reconcileChannelInventory(db, row.businessId, row.id); }
            catch (error) { if (!(error instanceof ChannelError)) throw error; }
          }
        }
        if (Date.now() - lastShopifyScan >= 5000) {
          lastShopifyScan = Date.now();
          const stores = await db.shopifySync.findMany({
            where: { businessId, nextPollAt: { lte: new Date() }, channel: { queue: { paused: false } },
              connection: { status: "ACTIVE", provider: "shopify", business: { isActive: true } } },
            orderBy: { nextPollAt: "asc" }, take: 15, select: { businessId: true, channelId: true },
          });
          for (const store of stores) await pollShopifyChannel(store.businessId, store.channelId);
          const active = await db.shopifySync.findMany({
            where: { businessId, inventoryOn: true, channel: { queue: { paused: false },
              OR: [{ reconciledAt: null }, { reconciledAt: { lte: new Date(Date.now() - 15000) } }] },
              connection: { status: "ACTIVE", business: { isActive: true } } },
            take: 15, orderBy: { channel: { reconciledAt: { sort: "asc", nulls: "first" } } },
            select: { channelId: true, businessId: true },
          });
          for (const store of active) {
            try { await reconcileChannelInventory(db, store.businessId, store.channelId); }
            catch (error) { if (!(error instanceof ChannelError)) throw error; }
          }
        }
        const processed = await runNextIntegrationJob(db, channelPublicationHandlers, businessId);
        if (!entries.length && !processed) {
          if (once) break;
          await wait(1000);
        }
      } catch {
        if (once) throw new Error("Unable to finish the channel worker run");
        console.error("Channel worker poll failed. Pending work stays in PostgreSQL.");
        await wait(2000);
      }
    }
  } finally {
    hooks?.deregister();
    await db.$disconnect();
  }
}

main().catch(() => {
  console.error("Channel worker stopped. Verify the worker environment and migrations.");
  process.exitCode = 1;
});
