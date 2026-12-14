"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { lockBusinessStock } from "@/lib/warehouse-access";
import { channelAdministrator, ChannelError, channelWarehouse, fixtureChannel, managedChannel, requireFixtureChannel } from "@/lib/channels/access";
import { isolatedFixturesEnabled } from "@/lib/fixture-environment";
import { gid } from "@/lib/shopify/client";
import { aliasSchema, channelEventSchema, channelIdValue, channelKinds, channelUnits, externalIdentity, normalizedStatus } from "@/lib/channels/contracts";
import { enqueueFixtureEvent, previewChannelOrder, processChannelInbox } from "@/lib/channels/inbox";
import { reconcileChannelInventory } from "@/lib/channels/publications";
import { lockIntegrationQueue } from "@/lib/integration-worker";

const scope = z.object({ businessId: channelIdValue, channelId: z.string().uuid() });
const settings = z.object({ businessId: channelIdValue, channelId: scope.shape.channelId.optional(),
  orderState: z.enum(["ALL", "OPEN", "CANCEL_PENDING", "CANCELLED"]).optional(),
  orderSearch: z.string().trim().max(100).optional(),
});
const saveChannel = settings.pick({ businessId: true, channelId: true }).extend({
  requestId: z.string().uuid(), key: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,49}$/, "Use a lowercase channel key with letters, digits or hyphens"),
  name: z.string().trim().min(1).max(80), customerId: channelIdValue,
});
const mappings = z.discriminatedUnion("type", [
  scope.extend({ type: z.literal("SKU"), externalSku: externalIdentity, productId: channelIdValue }),
  scope.extend({ type: z.literal("LOCATION"), externalLocationId: externalIdentity,
    warehouseId: channelIdValue, buffer: channelUnits, quota: channelUnits.nullable() }),
  scope.extend({ type: z.literal("STATUS"), sourceStatus: z.string().trim().toUpperCase().min(1).max(60), status: normalizedStatus }),
]);
const inputSource = scope.extend({ json: z.string().min(1).max(48_000) });
const jobAction = scope.extend({ jobId: z.string().uuid(), cycle: z.number().int().min(1) });
const inboxAction = scope.extend({ id: z.string().uuid(), action: z.enum(["RETRY", "DISCARD"]) });

async function respond<T>(operation: () => Promise<T>) {
  try { return { data: await operation(), error: null }; }
  catch (error) {
    if (error instanceof ChannelError) return { data: null, error: error.message };
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      return { data: null, error: [issue.path.join("."), issue.message].filter(Boolean).join(" · ") };
    }
    return { data: null, error: "The channel request could not be completed. Refresh the inbox or try again." };
  }
}

async function sessionFor(businessId: string) {
  const identity = await warehouseIdentity();
  if (identity.businessId !== businessId || !identity.userId) throw new ChannelError("ACCESS", "Select a business you administer");
  return identity.userId;
}

async function write<T>(businessId: string, operation: (tx: Prisma.TransactionClient, actor: Awaited<ReturnType<typeof channelAdministrator>>, authId: string) => Promise<T>) {
  const id = await sessionFor(businessId);
  return prisma.$transaction(async (tx) => {
    await lockBusinessStock(tx, businessId);
    return operation(tx, await channelAdministrator(tx, businessId, id), id);
  }, { timeout: 18_000 });
}

function parseJson(value: string) {
  let content: unknown;
  try { content = JSON.parse(value); } catch { throw new ChannelError("JSON", "Paste a valid JSON event"); }
  return channelEventSchema.parse(content);
}

export async function getChannelSettingsAction(input: z.input<typeof settings>) {
  return respond(async () => {
    const data = settings.parse(input);
    const authId = await sessionFor(data.businessId);
    await channelAdministrator(prisma, data.businessId, authId);
    const businessId = data.businessId;
    if (data.channelId) await managedChannel(prisma, businessId, data.channelId);
    const [channels, warehouses, products, customers, business, detail, shopifyConnections] = await Promise.all([
      prisma.salesChannel.findMany({ where: { businessId, OR: [{ connectionId: null }, { shopifySync: { isNot: null } }] }, orderBy: { name: "asc" },
        select: { id: true, name: true, key: true, customerId: true, connectionId: true, queue: { select: { paused: true } },
          connection: { select: { status: true, accountLabel: true } } } }),
      prisma.warehouse.findMany({ where: { businessId }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } }),
      prisma.product.findMany({ where: { businessId, isActive: true, trackInventory: true },
        select: { id: true, sku: true, name: true }, orderBy: { name: "asc" } }),
      prisma.party.findMany({ where: { businessId, isActive: true, type: { in: ["CUSTOMER", "BOTH"] } },
        select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.business.findUniqueOrThrow({ where: { id: businessId }, select: { currency: true } }),
      data.channelId ? readChannel(businessId, data.channelId, data.orderState, data.orderSearch) : null,
      prisma.integrationConnection.findMany({ where: { businessId, provider: "shopify", status: "ACTIVE" },
        select: { id: true, accountLabel: true } }),
    ]);
    return { channels, warehouses, products, customers, currency: business.currency, detail, shopifyConnections,
      fixturesEnabled: isolatedFixturesEnabled() };
  });
}

async function readChannel(businessId: string, channelId: string, orderState?: string, orderSearch?: string) {
  const filter = { businessId, channelId };
  const [channel, orders, inbox, stock, outbound] = await Promise.all([
    prisma.salesChannel.findUniqueOrThrow({ where: { id_businessId: { id: channelId, businessId } },
      select: { reconciledAt: true, reconciliationError: true, statusAliases: true,
        shopifySync: { select: { watermark: true, nextPollAt: true, lastPollAt: true, lastSweepAt: true, pollError: true,
          inventoryOn: true, shipmentsOn: true, cursor: true } },
        skus: { orderBy: { externalSku: "asc" } }, locations: { orderBy: { externalLocationId: "asc" } } } }),
    prisma.channelOrder.findMany({ where: { ...filter, ...(orderState === "OPEN" || orderState === "CANCEL_PENDING" || orderState === "CANCELLED"
      ? { state: orderState } : {}), ...(orderSearch ? { externalOrderId: { contains: orderSearch, mode: "insensitive" } } : {}) },
      orderBy: { updatedAt: "desc" }, take: 50,
      select: { id: true, externalOrderId: true, state: true, sourceStatus: true, lastRevision: true, currency: true,
        sale: { select: { id: true, saleNumber: true, totalAmount: true, paidAmount: true, warehouseId: true } },
        order: { select: { id: true, lines: { select: { ordered: true, fulfilled: true, allocated: true, cancelled: true } },
          packages: { select: { status: true } } } } },
    }),
    prisma.channelInbox.findMany({ where: filter, orderBy: [{ receivedAt: "desc" }, { id: "desc" }], take: 50,
      select: { id: true, externalEventId: true, externalOrderId: true, revision: true, status: true, code: true, message: true,
        attempts: true, processedAt: true, receivedAt: true, providerUpdatedAt: true } }),
    prisma.channelStock.findMany({ where: filter, orderBy: [{ externalLocationId: "asc" }, { externalSku: "asc" }] }),
    prisma.integrationJob.findMany({ where: { businessId, queueId: channelId, kind: { in: [...channelKinds] } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50,
      select: { id: true, kind: true, status: true, resultCode: true, cycle: true, attemptsUsed: true, createdAt: true, nextRunAt: true,
        attempts: { orderBy: { startedAt: "desc" }, take: 1, select: { finishedAt: true } },
        event: { select: { payload: true } } },
    }),
  ]);
  return { ...channel, channelId, stock, inbox, outbound, orders: orders.map(({ sale, ...row }) => ({
    ...row, sale: sale ? { ...sale, totalAmount: sale.totalAmount.toFixed(2), paidAmount: sale.paidAmount.toFixed(2),
      payment: sale.paidAmount.isZero() ? "Unpaid" : sale.paidAmount.gte(sale.totalAmount) ? "Paid" : "Part paid" } : null,
  })) };
}

export async function saveChannelAction(input: z.input<typeof saveChannel>) {
  return respond(async () => {
    const data = saveChannel.parse(input);
    return write(data.businessId, async (tx, actor, authId) => {
      const customer = await tx.party.findFirst({ where: { id: data.customerId, businessId: actor.businessId,
        isActive: true, type: { in: ["CUSTOMER", "BOTH"] } }, select: { id: true } });
      if (!customer) throw new ChannelError("CUSTOMER", "Select an active customer account in this business");
      if (data.channelId) {
        const current = await managedChannel(tx, actor.businessId, data.channelId);
        await lockIntegrationQueue(tx, actor.businessId, current.id);
        if (data.customerId !== current.customerId && await tx.channelOrder.count({
          where: { businessId: actor.businessId, channelId: current.id, saleId: { not: null } },
        })) throw new ChannelError("CUSTOMER", "Create a new channel to use a different customer account for imported sales");
        return tx.salesChannel.update({ where: { id: current.id },
          data: { name: data.name, customerId: customer.id, operatorAuthId: authId }, select: { id: true } });
      }
      requireFixtureChannel();
      const existing = await tx.salesChannel.findUnique({ where: { id_businessId: { id: data.requestId, businessId: actor.businessId } } });
      if (existing) return { id: existing.id };
      if (await tx.salesChannel.findUnique({ where: { businessId_key: { businessId: actor.businessId, key: data.key } } })) {
        throw new ChannelError("DUPLICATE", "Choose a unique channel key");
      }
      await tx.integrationQueue.create({ data: { id: data.requestId, businessId: actor.businessId } });
      return tx.salesChannel.create({ data: { id: data.requestId, businessId: actor.businessId, name: data.name,
        key: data.key, customerId: customer.id, operatorAuthId: authId }, select: { id: true } });
    });
  });
}

export async function setChannelPausedAction(input: z.input<typeof scope> & { paused: boolean }) {
  return respond(async () => {
    const data = scope.extend({ paused: z.boolean() }).parse(input);
    return write(data.businessId, async (tx, actor) => {
      const channel = await managedChannel(tx, actor.businessId, data.channelId);
      await lockIntegrationQueue(tx, actor.businessId, channel.id);
      if (!data.paused) await channelAdministrator(tx, actor.businessId, channel.operatorAuthId);
      if (!data.paused && channel.connection && channel.connection.status !== "ACTIVE") {
        throw new ChannelError("ACCESS", "Reconnect or resume the Shopify connection before resuming the channel");
      }
      if (!data.paused && !channel.connectionId) requireFixtureChannel();
      return tx.integrationQueue.update({ where: { id: channel.id }, data: { paused: data.paused }, select: { paused: true } });
    });
  });
}

export async function saveChannelMappingAction(input: z.input<typeof mappings>) {
  return respond(async () => {
    const data = mappings.parse(input);
    return write(data.businessId, async (tx, actor) => {
      const channel = await managedChannel(tx, actor.businessId, data.channelId);
      await lockIntegrationQueue(tx, actor.businessId, channel.id);
      const mapping = { channelId: channel.id, businessId: actor.businessId };
      if (data.type === "SKU") {
        if (channel.shopifySync && !gid("ProductVariant").safeParse(data.externalSku).success) {
          throw new ChannelError("SKU", "Use the Shopify variant ID from the catalog");
        }
        if (!await tx.product.findFirst({ where: { id: data.productId, businessId: actor.businessId, isActive: true, trackInventory: true }, select: { id: true } })) {
          throw new ChannelError("SKU", "Select an active tracked product in this business");
        }
        const prior = await tx.channelSku.findUnique({ where: { channelId_productId: { channelId: channel.id, productId: data.productId } } });
        if (prior && prior.externalSku !== data.externalSku) throw new ChannelError("SKU", "This product already has a SKU mapping in the channel");
        const where = { channelId_externalSku: { channelId: channel.id, externalSku: data.externalSku } };
        if (!await tx.channelSku.findUnique({ where }) && await tx.channelSku.count({ where: mapping }) >= 80) {
          throw new ChannelError("LIMIT", "This fixture channel supports up to 80 SKUs");
        }
        await tx.channelSku.upsert({ where, update: { productId: data.productId },
          create: { ...mapping, externalSku: data.externalSku, productId: data.productId } });
      } else if (data.type === "LOCATION") {
        if (channel.shopifySync && !gid("Location").safeParse(data.externalLocationId).success) {
          throw new ChannelError("LOCATION", "Use the Shopify location ID from the catalog");
        }
        await channelWarehouse(tx, actor, data.warehouseId);
        const prior = await tx.channelLocation.findUnique({ where: { channelId_warehouseId: { channelId: channel.id, warehouseId: data.warehouseId } } });
        if (prior && prior.externalLocationId !== data.externalLocationId) throw new ChannelError("LOCATION", "This warehouse already has a location mapping in the channel");
        const where = { channelId_externalLocationId: { channelId: channel.id, externalLocationId: data.externalLocationId } };
        if (!await tx.channelLocation.findUnique({ where }) && await tx.channelLocation.count({ where: mapping }) >= 8) {
          throw new ChannelError("LIMIT", "This fixture channel supports up to eight locations");
        }
        const target = { warehouseId: data.warehouseId, buffer: data.buffer, quota: data.quota };
        await tx.channelLocation.upsert({ where, update: target, create: { ...mapping, ...target, externalLocationId: data.externalLocationId } });
      } else {
        if (channel.shopifySync) throw new ChannelError("STATUS", "Shopify statuses come from the adapter and do not need aliases");
        if (normalizedStatus.safeParse(data.sourceStatus).success || ["__PROTO__", "CONSTRUCTOR", "PROTOTYPE"].includes(data.sourceStatus)) {
          throw new ChannelError("STATUS", "Use a source status other than the reserved normalized statuses");
        }
        const aliases = aliasSchema.parse(channel.statusAliases);
        await tx.salesChannel.update({ where: { id: channel.id }, data: { statusAliases: { ...aliases, [data.sourceStatus]: data.status } } });
      }
      return { id: channel.id };
    });
  });
}

export async function previewChannelAction(input: z.input<typeof inputSource>) {
  return respond(async () => {
    const data = inputSource.parse(input);
    const actor = await channelAdministrator(prisma, data.businessId, await sessionFor(data.businessId));
    return previewChannelOrder(prisma, await fixtureChannel(prisma, actor.businessId, data.channelId), actor, parseJson(data.json));
  });
}

export async function submitChannelEventAction(input: z.input<typeof inputSource>) {
  return respond(async () => {
    const data = inputSource.parse(input);
    const inbox = await write(data.businessId, async (tx, actor) =>
      enqueueFixtureEvent(tx, await fixtureChannel(tx, actor.businessId, data.channelId), parseJson(data.json)));
    const { id, status, code, message } = await processChannelInbox(prisma, data.businessId, data.channelId, inbox.id);
    return { id, status, code, message };
  });
}

export async function changeChannelInboxAction(input: z.input<typeof inboxAction>) {
  return respond(async () => {
    const data = inboxAction.parse(input);
    const next = await write(data.businessId, async (tx, actor) => {
      await managedChannel(tx, actor.businessId, data.channelId);
      const where = { id: data.id, businessId: actor.businessId, channelId: data.channelId };
      const row = await tx.channelInbox.findFirst({ where });
      if (!row) throw new ChannelError("ACCESS", "Inbox entry not found or access denied");
      if (data.action === "RETRY" && row.code === "SHOPIFY_TIMESTAMP_CONFLICT") {
        throw new ChannelError("SHOPIFY_TIMESTAMP_CONFLICT", "Rescan after Shopify assigns a newer revision");
      }
      if (row.status !== "EXCEPTION" && row.status !== "PENDING") return row;
      return tx.channelInbox.update({ where: { id: row.id }, data: data.action === "RETRY"
        ? { status: "PENDING", code: null, message: null }
        : { status: "DISCARDED", code: "DISCARDED", message: "Discarded by an administrator", processedAt: new Date() } });
    });
    const result = data.action === "RETRY" ? await processChannelInbox(prisma, data.businessId, data.channelId, next.id) : next;
    return { id: result.id, status: result.status, message: result.message };
  });
}

export async function getChannelInboxSourceAction(input: z.input<typeof scope> & { id: string }) {
  return respond(async () => {
    const data = scope.extend({ id: z.string().uuid() }).parse(input);
    const actor = await channelAdministrator(prisma, data.businessId, await sessionFor(data.businessId));
    await managedChannel(prisma, actor.businessId, data.channelId);
    const row = await prisma.channelInbox.findFirst({
      where: { id: data.id, businessId: actor.businessId, channelId: data.channelId }, select: { payload: true, providerSnapshot: true },
    });
    if (!row) throw new ChannelError("ACCESS", "Inbox entry not found or access denied");
    return { json: JSON.stringify(row.providerSnapshot ? { normalized: row.payload, shopify: row.providerSnapshot } : row.payload, null, 2) };
  });
}

export async function reconcileChannelAction(input: z.input<typeof scope>) {
  return respond(async () => {
    const data = scope.parse(input);
    const userId = await sessionFor(data.businessId);
    await channelAdministrator(prisma, data.businessId, userId);
    const channel = await managedChannel(prisma, data.businessId, data.channelId);
    return reconcileChannelInventory(prisma, data.businessId, data.channelId, userId, !!channel.shopifySync);
  });
}

export async function retryChannelPublicationAction(input: z.input<typeof jobAction>) {
  return respond(async () => {
    const data = jobAction.parse(input);
    return write(data.businessId, async (tx, actor) => {
      const channel = await managedChannel(tx, actor.businessId, data.channelId);
      await lockIntegrationQueue(tx, actor.businessId, channel.id);
      const job = await tx.integrationJob.findFirst({ where: { id: data.jobId, businessId: actor.businessId,
        queueId: channel.id, kind: { in: [...channelKinds] } } });
      if (!job) throw new ChannelError("ACCESS", "Publication not found or access denied");
      const changed = await tx.integrationJob.updateMany({ where: { id: job.id, status: "FAILED", cycle: data.cycle },
        data: { status: "READY", cycle: { increment: 1 }, attemptsUsed: 0, resultCode: null, nextRunAt: new Date() } });
      return { queued: changed.count === 1 };
    });
  });
}
