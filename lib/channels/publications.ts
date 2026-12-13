import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { channelAdministrator, ChannelError, managedChannel, requireFixtureChannel } from "@/lib/channels/access";
import { publishConnectedJob } from "@/lib/shopify/publications";
import { lockBusinessStock } from "@/lib/warehouse-access";
import type { JobResult } from "@/lib/integration-worker";

type Tx = Prisma.TransactionClient;
type Event = { id: string; businessId: string; warehouseId: string; operationId: string; type: string; entityId: string; orderId: string; payload: Prisma.InputJsonObject };

async function queueEvents(tx: Tx, channelId: string, events: Event[], kind: string) {
  if (!events.length) return;
  await tx.integrationEvent.createMany({ data: events });
  await tx.integrationJob.createMany({ data: events.map(({ id, businessId }) => ({ businessId, queueId: channelId, eventId: id, kind })) });
}

export async function queueChannelShipment(tx: Tx, scope: {
  businessId: string; warehouseId: string; orderId: string; operationId: string;
}, input: { packageId: string } | { lineId: string }) {
  const order = await tx.channelOrder.findUnique({
    where: { orderId_businessId: { orderId: scope.orderId, businessId: scope.businessId } },
    include: { channel: { select: { connectionId: true, key: true } }, order: { select: { warehouseId: true } } },
  });
  if (!order || order.order?.warehouseId !== scope.warehouseId || (order.channel.connectionId && !("packageId" in input))) return;
  const entityId = "packageId" in input ? input.packageId : input.lineId;
  const parcel = "packageId" in input ? await tx.warehousePackage.findFirstOrThrow({
    where: { id: input.packageId, businessId: scope.businessId, orderId: scope.orderId, warehouseId: scope.warehouseId },
    select: { status: true, shipment: true, items: { select: { lineId: true, quantity: true, delivered: true } } },
  }) : null;
  const lines = await tx.channelOrderLine.findMany({
    where: { orderLinkId: order.id }, select: { externalLineId: true, externalSku: true,
      saleItem: { select: { fulfillmentLineId: true, fulfillmentLine: { select: { fulfilled: true } } } } },
  });
  const type = "channel.shipment";
  const sequence = 1 + await tx.integrationEvent.count({ where: { businessId: scope.businessId, type, entityId } });
  const items = lines.flatMap((line) => {
    const item = parcel?.items.find((entry) => entry.lineId === line.saleItem.fulfillmentLineId);
    if (!item && !("lineId" in input && input.lineId === line.saleItem.fulfillmentLineId)) return [];
    return [{ lineId: line.externalLineId, sku: line.externalSku,
      shipped: item?.quantity ?? line.saleItem.fulfillmentLine?.fulfilled ?? 0, delivered: item?.delivered ?? null }];
  });
  await queueEvents(tx, order.channelId, [{
    id: randomUUID(), businessId: scope.businessId, warehouseId: scope.warehouseId, orderId: scope.orderId,
    type, entityId, operationId: "channel-shipment:" + scope.operationId,
    payload: { version: 1, channel: order.channel.key, externalOrderId: order.externalOrderId,
      locationId: order.externalLocationId, shipmentId: entityId, sequence, items,
      status: parcel?.status ?? "DISPATCHED", carrier: parcel?.shipment?.carrier ?? null,
      tracking: parcel?.shipment?.tracking ?? null, shippedOn: parcel?.shipment?.shippedOn.toISOString().slice(0, 10) ?? null,
      deliveredOn: parcel?.shipment?.lastDeliveryOn?.toISOString().slice(0, 10) ?? null },
  }], "CHANNEL_SHIPMENT");
}

export async function reconcileChannelInventory(db: PrismaClient, businessId: string, channelId: string, userId?: string, force = false) {
  try {
    return await db.$transaction(async (tx) => {
      await lockBusinessStock(tx, businessId);
      if (userId) await channelAdministrator(tx, businessId, userId);
      const channel = await managedChannel(tx, businessId, channelId);
      if (!channel.connectionId) requireFixtureChannel();
      await channelAdministrator(tx, businessId, channel.operatorAuthId);
      if (channel.queue.paused) throw new ChannelError("PAUSED", "Resume the channel before reconciling inventory");
      const skus = await tx.channelSku.findMany({
        where: { businessId, channelId }, include: { product: { select: { isActive: true, trackInventory: true } } },
      });
      const locations = await tx.channelLocation.findMany({ where: { businessId, channelId } });
      const previousRows = await tx.channelStock.findMany({ where: { businessId, channelId } });
      const key = (a: string, b: string) => JSON.stringify([a, b]);
      const old = new Map(previousRows.map((row) => [key(row.externalSku, row.externalLocationId), row]));
      const stock = await tx.inventory.findMany({
        where: { businessId, warehouseId: { in: locations.map((row) => row.warehouseId) }, productId: { in: skus.map((row) => row.productId) } },
      });
      const counts = new Map(stock.map((row) => [key(row.productId, row.warehouseId), row]));
      const events: Event[] = [];
      const created: Prisma.ChannelStockCreateManyInput[] = [];
      const now = new Date();
      for (const location of locations) {
        for (const sku of skus) {
          const stock = counts.get(key(sku.productId, location.warehouseId));
          if (stock && (stock.availableQty < 0 || stock.reservedQty < stock.orderReservedQty || stock.availableQty !== stock.quantity - stock.reservedQty)) {
            throw new ChannelError("STOCK_RECONCILIATION", `Reconcile warehouse inventory for SKU ${sku.externalSku}`);
          }
          const quantity = sku.product.isActive && sku.product.trackInventory
            ? Math.min(location.quota ?? Infinity, Math.max(0, (stock?.availableQty ?? 0) - location.buffer)) : 0;
          const previous = old.get(key(sku.externalSku, location.externalLocationId));
          if (!force && previous?.quantity === quantity && previous.warehouseId === location.warehouseId && previous.productId === sku.productId &&
              (!channel.shopifySync?.inventoryOn || now.getTime() - previous.computedAt.getTime() < 600000)) continue;
          const current = { warehouseId: location.warehouseId, productId: sku.productId, quantity,
            version: (previous?.version ?? 0) + 1, computedAt: now };
          const id = previous?.id ?? randomUUID();
          if (previous) await tx.channelStock.update({ where: { id }, data: current });
          else created.push({ ...current, id, businessId, channelId, externalSku: sku.externalSku, externalLocationId: location.externalLocationId });
          if (!channel.connectionId || channel.shopifySync?.inventoryOn) events.push({
            id: randomUUID(), businessId, warehouseId: current.warehouseId, operationId: `channel-inventory:${id}:${current.version}`,
            type: "channel.inventory", entityId: id, orderId: "", payload: { version: 1, sequence: current.version,
              channel: channel.key, sku: sku.externalSku, locationId: location.externalLocationId, quantity },
          });
        }
      }
      if (created.length) await tx.channelStock.createMany({ data: created });
      await queueEvents(tx, channelId, events, "CHANNEL_INVENTORY");
      await tx.salesChannel.update({ where: { id: channelId }, data: { reconciledAt: now, reconciliationError: null } });
      return { queued: events.length };
    }, { timeout: 18_000 });
  } catch (error) {
    if (error instanceof ChannelError && (error.code === "STOCK_RECONCILIATION" || (!userId && error.code === "ACCESS"))) {
      await db.salesChannel.updateMany({ where: { id: channelId, businessId }, data: { reconciledAt: new Date(), reconciliationError: error.message } });
    }
    throw error;
  }
}

export const channelPublicationHandlers = { CHANNEL_INVENTORY: { run: stageFixture }, CHANNEL_SHIPMENT: { run: stageFixture } };

async function stageFixture(tx: Tx, job: { businessId: string; queueId: string; eventId: string; kind: string }): Promise<JobResult> {
  try {
    const channel = await managedChannel(tx, job.businessId, job.queueId);
    if (!channel.connectionId) requireFixtureChannel();
    const actor = await channelAdministrator(tx, job.businessId, channel.operatorAuthId);
    const event = await tx.integrationEvent.findUniqueOrThrow({ where: { id_businessId: { id: job.eventId, businessId: job.businessId } } });
    const expected = job.kind === "CHANNEL_INVENTORY" ? "channel.inventory" : "channel.shipment";
    const payload = event.payload as { channel?: string; sequence?: number } | null;
    if (event.type !== expected || payload?.channel !== channel.key) return { outcome: "fail", code: "CHANNEL_EXPORT_SCOPE" };
    if (job.kind === "CHANNEL_INVENTORY") {
      const current = await tx.channelStock.findFirst({
        where: { id: event.entityId, businessId: actor.businessId, channelId: channel.id },
      });
      if (!current || current.version !== payload.sequence || current.warehouseId !== event.warehouseId) {
        return { outcome: "success", code: "SUPERSEDED" };
      }
      const sku = await tx.channelSku.findUnique({
        where: { channelId_externalSku: { channelId: channel.id, externalSku: current.externalSku } },
      });
      const location = await tx.channelLocation.findUnique({
        where: { channelId_externalLocationId: { channelId: channel.id, externalLocationId: current.externalLocationId } },
      });
      if (sku?.productId !== current.productId || location?.warehouseId !== current.warehouseId) {
        return { outcome: "success", code: "SUPERSEDED" };
      }
      if (channel.shopifySync && sku && location) {
        const stock = await tx.inventory.findFirst({ where: { businessId: actor.businessId, warehouseId: current.warehouseId, productId: current.productId },
          include: { product: { select: { isActive: true, trackInventory: true } } } });
        if (stock && (stock.availableQty < 0 || stock.availableQty !== stock.quantity - stock.reservedQty || stock.reservedQty < stock.orderReservedQty)) {
          return { outcome: "fail", code: "STOCK_RECONCILIATION" };
        }
        const available = stock?.product.isActive && stock.product.trackInventory
          ? Math.min(location.quota ?? Infinity, Math.max(0, stock.availableQty - location.buffer)) : 0;
        if (available !== current.quantity) return { outcome: "success", code: "SUPERSEDED" };
      }
    } else if (!await tx.channelOrder.findFirst({
      where: { businessId: actor.businessId, channelId: channel.id, orderId: event.orderId, order: { warehouseId: event.warehouseId } },
      select: { id: true },
    })) return { outcome: "fail", code: "CHANNEL_EXPORT_SCOPE" };
    if (channel.shopifySync) return await publishConnectedJob(tx, channel, event, job.kind);
    return { outcome: "success", code: "FIXTURE_EXPORT_READY" };
  } catch (error) {
    if (error instanceof ChannelError) return { outcome: "fail", code: error.code };
    throw error;
  }
}
