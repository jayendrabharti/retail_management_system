"use server";

import { z } from "zod";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { channelAdministrator, ChannelError, managedChannel } from "@/lib/channels/access";
import { channelIdValue } from "@/lib/channels/contracts";
import { reconcileChannelInventory } from "@/lib/channels/publications";
import { ConnectionError } from "@/lib/connections/errors";
import { captureConnectionWork, runConnectionWork } from "@/lib/connections/registry";
import { lockIntegrationQueue } from "@/lib/integration-worker";
import { catalogPage } from "@/lib/shopify/orders";
import { fetchShopifyOrder, pollShopifyChannel, shopifyChannelWork } from "@/lib/shopify/sync";
import { lockBusinessStock } from "@/lib/warehouse-access";

const scope = z.object({ businessId: channelIdValue, channelId: z.string().uuid() });
const create = scope.omit({ channelId: true }).extend({ connectionId: z.string().uuid(), requestId: z.string().uuid(),
  key: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,49}$/), name: z.string().trim().min(1).max(80), customerId: channelIdValue,
});
const order = scope.extend({ externalId: z.string().trim().min(1).max(120), apply: z.boolean() });
const catalog = scope.extend({ tab: z.enum(["variants", "locations"]), cursor: z.string().max(2048).nullable().optional(),
  sku: z.string().trim().regex(/^[A-Za-z0-9._ -]{1,80}$/).optional(),
});

async function session(businessId: string) {
  const user = await warehouseIdentity();
  if (user.businessId !== businessId) throw new ChannelError("ACCESS", "Select the business that owns this channel");
  await channelAdministrator(prisma, businessId, user.userId);
  return user.userId!;
}

async function respond<T>(work: () => Promise<T>) {
  try { return { data: await work(), error: null }; }
  catch (error) {
    const valid = error instanceof ChannelError || error instanceof ConnectionError;
    return { data: null, error: valid ? error.message : error instanceof z.ZodError
      ? error.issues[0].message : "Shopify work could not be completed. Check the connection and try again." };
  }
}

export async function createShopifyChannelAction(input: z.input<typeof create>) {
  return respond(async () => {
    const data = create.parse(input);
    const userId = await session(data.businessId);
    const reference = await captureConnectionWork({ businessId: data.businessId, connectionId: data.connectionId, capability: "shopify:connect" });
    await runConnectionWork(reference, async () => null);
    return prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, data.businessId);
      await channelAdministrator(tx, data.businessId, userId);
      const connection = await tx.integrationConnection.findFirst({ where: { id: data.connectionId, businessId: data.businessId,
        provider: "shopify", status: "ACTIVE", generation: reference.generation }, select: { id: true } });
      if (!connection) throw new ChannelError("ACCESS", "The Shopify connection changed. Reconnect before continuing");
      const existing = await tx.shopifySync.findUnique({ where: { connectionId_businessId: { connectionId: data.connectionId, businessId: data.businessId } } });
      if (existing) return { id: existing.channelId };
      const customer = await tx.party.findFirst({ where: { id: data.customerId, businessId: data.businessId, isActive: true,
        type: { in: ["CUSTOMER", "BOTH"] } }, select: { id: true } });
      if (!customer) throw new ChannelError("CUSTOMER", "Select an active customer account in this business");
      if (await tx.salesChannel.findUnique({ where: { businessId_key: { businessId: data.businessId, key: data.key } } })) {
        throw new ChannelError("KEY", "Choose a unique channel key");
      }
      await tx.integrationQueue.create({ data: { id: data.requestId, businessId: data.businessId, paused: true } });
      const row = await tx.salesChannel.create({ data: { id: data.requestId, businessId: data.businessId, connectionId: connection.id,
        key: data.key, name: data.name, customerId: customer.id, operatorAuthId: userId }, select: { id: true } });
      await tx.shopifySync.create({ data: { channelId: row.id, businessId: data.businessId, connectionId: connection.id } });
      return row;
    });
  });
}

export async function getShopifyCatalogAction(input: z.input<typeof catalog>) {
  return respond(async () => {
    const data = catalog.parse(input);
    const userId = await session(data.businessId);
    const { reference } = await shopifyChannelWork(data.businessId, data.channelId, "catalog", userId);
    return runConnectionWork(reference, (_, credential) => catalogPage(data.businessId, credential, {
      variants: data.tab === "variants", locations: data.tab === "locations",
      variantsAfter: data.tab === "variants" ? data.cursor ?? null : null,
      locationsAfter: data.tab === "locations" ? data.cursor ?? null : null,
      search: data.sku ? 'sku:"' + data.sku + '"' : null,
    }));
  });
}

export async function fetchShopifyOrderAction(input: z.input<typeof order>) {
  return respond(async () => {
    const data = order.parse(input);
    return fetchShopifyOrder(data.businessId, data.channelId, await session(data.businessId), data.externalId, data.apply);
  });
}

export async function shopifyPollAction(input: z.input<typeof scope> & { rescan: boolean }) {
  return respond(async () => {
    const data = scope.extend({ rescan: z.boolean() }).parse(input);
    const userId = await session(data.businessId);
    const { state } = await shopifyChannelWork(data.businessId, data.channelId, "orders", userId);
    if (state.pollError === "RATE_LIMITED" && state.nextPollAt > new Date()) return { pollError: state.pollError, cursor: state.cursor };
    await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, data.businessId);
      await channelAdministrator(tx, data.businessId, userId);
      const channel = await managedChannel(tx, data.businessId, data.channelId);
      if (!channel.shopifySync || channel.queue.paused) throw new ChannelError("PAUSED", "Resume the Shopify channel before polling");
      await tx.shopifySync.update({ where: { channelId: data.channelId }, data: {
        nextPollAt: new Date(), pollVersion: { increment: 1 },
        ...(data.rescan ? { windowFrom: null, windowEnd: null, cursor: null, lastSweepAt: null } : {}),
      } });
    });
    await pollShopifyChannel(data.businessId, data.channelId);
    return prisma.shopifySync.findUniqueOrThrow({ where: { channelId_businessId: { channelId: data.channelId, businessId: data.businessId } },
      select: { pollError: true, cursor: true } });
  });
}

export async function setShopifyWritesAction(input: z.input<typeof scope> & { inventoryOn: boolean; shipmentsOn: boolean }) {
  return respond(async () => {
    const data = scope.extend({ inventoryOn: z.boolean(), shipmentsOn: z.boolean() }).parse(input);
    const userId = await session(data.businessId);
    const changed = await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, data.businessId);
      await lockIntegrationQueue(tx, data.businessId, data.channelId);
      await channelAdministrator(tx, data.businessId, userId);
      const channel = await managedChannel(tx, data.businessId, data.channelId);
      if (!channel.shopifySync) throw new ChannelError("ACCESS", "Shopify channel not found");
      if ((data.inventoryOn || data.shipmentsOn) && channel.connection?.status !== "ACTIVE") {
        throw new ChannelError("ACCESS", "Reconnect the Shopify development store before enabling writes");
      }
      await tx.shopifySync.update({ where: { channelId: channel.id }, data: {
        inventoryOn: data.inventoryOn, shipmentsOn: data.shipmentsOn,
      } });
      return data.inventoryOn && !channel.shopifySync.inventoryOn && !channel.queue.paused;
    });
    if (changed) return reconcileChannelInventory(prisma, data.businessId, data.channelId, userId, true);
    return { queued: 0 };
  });
}
