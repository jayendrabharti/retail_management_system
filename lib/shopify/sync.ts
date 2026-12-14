import "server-only";

import prisma from "@/prisma/client";
import { ChannelError, channelAdministrator, managedChannel } from "@/lib/channels/access";
import { enqueueShopifyEvent, previewChannelOrder, processChannelInbox } from "@/lib/channels/inbox";
import { captureConnectionWork, runConnectionWork, type ConnectionWorkReference } from "@/lib/connections/registry";
import { ConnectionError } from "@/lib/connections/errors";
import { gid, ShopifyError } from "@/lib/shopify/client";
import { normalizeShopifyOrder, readShopifyOrder, shopifyOrderPage, type ShopifyOrder } from "@/lib/shopify/orders";
import { lockBusinessStock } from "@/lib/warehouse-access";

const minute = 60_000;
const day = 24 * 60 * minute;
const sweepWindow = 7 * day;

export function externalOrderGid(value: string) {
  const text = value.trim();
  const parsed = gid("Order").safeParse(/^[1-9][0-9]{0,30}$/.test(text) ? "gid://shopify/Order/" + text : text);
  if (!parsed.success) throw new ChannelError("SHOPIFY_ORDER_ID", "Enter the Shopify Admin order ID or its GraphQL ID");
  return parsed.data;
}

export async function shopifyChannelWork(businessId: string, channelId: string, capability: string, userId?: string) {
  const channel = await managedChannel(prisma, businessId, channelId);
  if (!channel.shopifySync || !channel.connectionId) throw new ChannelError("ACCESS", "Shopify channel not found");
  const actor = await channelAdministrator(prisma, businessId, userId ?? channel.operatorAuthId);
  if (userId) await channelAdministrator(prisma, businessId, channel.operatorAuthId);
  if (channel.queue.paused && capability !== "catalog") throw new ChannelError("PAUSED", "Resume the Shopify channel before starting work");
  const reference = await captureConnectionWork({ businessId, connectionId: channel.connectionId, capability: "shopify:" + capability });
  return { channel, actor, state: channel.shopifySync, reference };
}

async function normalizeForChannel(businessId: string, channelId: string, order: ShopifyOrder) {
  const previous = await prisma.channelOrder.findFirst({
    where: { businessId, channelId, externalOrderId: order.id, saleId: { not: null } }, select: { id: true },
  });
  return normalizeShopifyOrder(order, !!previous);
}

async function storeOrder(reference: ConnectionWorkReference, channelId: string, order: Awaited<ReturnType<typeof normalizeForChannel>>,
  progress?: { version: number; windowFrom: Date; windowEnd: Date; cursor: string | null; complete: boolean; sweep: boolean }) {
  return prisma.$transaction(async (tx) => {
    await lockBusinessStock(tx, reference.businessId);
    const channel = await managedChannel(tx, reference.businessId, channelId);
    await channelAdministrator(tx, reference.businessId, channel.operatorAuthId);
    if (!channel.shopifySync || (progress && channel.shopifySync.pollVersion !== progress.version)) return null;
    const inbox = await enqueueShopifyEvent(tx, channel, { ...reference, ...order });
    if (progress) {
      await tx.shopifySync.update({ where: { channelId }, data: pollUpdates(progress) });
    }
    return inbox;
  }, { timeout: 15000 });
}

function pollUpdates(input: { windowFrom: Date; windowEnd: Date; cursor: string | null; complete: boolean; sweep: boolean }) {
  const now = new Date();
  return {
    cursor: input.complete ? null : input.cursor, windowFrom: input.complete ? null : input.windowFrom,
    windowEnd: input.complete ? null : input.windowEnd, watermark: input.complete ? input.windowEnd : undefined,
    lastSweepAt: input.complete && input.sweep ? now : undefined,
    pollVersion: { increment: 1 }, lastPollAt: now, pollError: null,
    nextPollAt: input.complete ? new Date(now.getTime() + minute) : now,
  };
}

export async function fetchShopifyOrder(businessId: string, channelId: string, userId: string, externalId: string, apply: boolean) {
  const id = externalOrderGid(externalId);
  const { actor, channel, reference } = await shopifyChannelWork(businessId, channelId, "orders", userId);
  const { order } = await runConnectionWork(reference, (_, credential) => readShopifyOrder(businessId, credential, id));
  if (!order || order.id !== id) throw new ChannelError("SHOPIFY_ORDER_MISSING", "Shopify did not return that order");
  const normalized = await normalizeForChannel(businessId, channelId, order);
  if (!apply) {
    const preview = await previewChannelOrder(prisma, channel, actor, { ...normalized.event, eventId: "preview", revision: 2147483647 });
    return { preview, number: order.name, payment: order.displayFinancialStatus, providerFulfillment: order.displayFulfillmentStatus };
  }
  const row = await storeOrder(reference, channelId, normalized);
  if (!row) throw new ChannelError("ACCESS", "The Shopify channel changed. Try again");
  const outcome = await processChannelInbox(prisma, businessId, channelId, row.id);
  return { inbox: { id: outcome.id, status: outcome.status, code: outcome.code, message: outcome.message }, number: order.name };
}

export async function pollShopifyChannel(businessId: string, channelId: string) {
  let version: number | undefined;
  try {
    const { state, reference } = await shopifyChannelWork(businessId, channelId, "orders");
    version = state.pollVersion;
    const now = Date.now();
    if (state.nextPollAt.getTime() > now) return;
    const sweep = !state.lastSweepAt || now - state.lastSweepAt.getTime() >= 6 * 60 * minute;
    const windowEnd = state.windowEnd ?? new Date(now - 10_000);
    const windowFrom = state.windowFrom ?? (sweep || !state.watermark
      ? new Date(windowEnd.getTime() - sweepWindow) : new Date(state.watermark.getTime() - 2 * minute));
    const { orders, order } = await runConnectionWork(reference, async (_, credential) => {
      const { orders } = await shopifyOrderPage(businessId, credential, windowFrom, windowEnd, state.cursor);
      const edge = orders.edges[0];
      if (orders.pageInfo.hasNextPage && (!edge || edge.cursor === state.cursor)) throw new ShopifyError("SHOPIFY_RESPONSE");
      if (!edge) return { orders, order: null };
      const { order } = await readShopifyOrder(businessId, credential, edge.node.id);
      if (!order || order.id !== edge.node.id) throw new ShopifyError("SHOPIFY_RESPONSE");
      return { orders, order };
    });
    const progress = { version, windowEnd, windowFrom, cursor: orders.edges[0]?.cursor ?? null,
      complete: !orders.pageInfo.hasNextPage, sweep: state.windowFrom ? windowEnd.getTime() - windowFrom.getTime() >= sweepWindow : sweep };
    if (order && new Date(order.updatedAt) <= windowEnd) {
      const row = await storeOrder(reference, channelId, await normalizeForChannel(businessId, channelId, order), progress);
      if (row) await processChannelInbox(prisma, businessId, channelId, row.id);
    } else {
      // An order updated after the frozen upper bound will be included in the next overlapping window.
      await prisma.shopifySync.updateMany({
        where: { channelId, businessId, pollVersion: version, connection: { status: "ACTIVE", generation: reference.generation },
          channel: { queue: { paused: false } } }, data: pollUpdates(progress),
      });
    }
  } catch (error) {
    const code = error instanceof ConnectionError || error instanceof ChannelError ? error.code : "SHOPIFY_POLL";
    const delay = error instanceof ShopifyError && error.retryAfterMs ? error.retryAfterMs : minute;
    await prisma.shopifySync.updateMany({ where: { channelId, businessId, pollVersion: version },
      data: { pollError: code, nextPollAt: new Date(Date.now() + delay), lastPollAt: new Date() },
    });
  }
}
