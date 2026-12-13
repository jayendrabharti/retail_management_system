import "server-only";

import { createHash } from "node:crypto";
import type { ChannelInbox, Prisma, PrismaClient, SalesChannel } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { ChannelError, channelAdministrator, channelWarehouse, managedChannel, requireFixtureChannel } from "@/lib/channels/access";
import { aliasSchema, channelEventSchema, normalizedStatus, type ChannelEvent, type SourceOrder } from "@/lib/channels/contracts";
import { pricedQuantity, reconcileCommercialSale } from "@/lib/commercial-money";
import { appendCommercialLine, createCommercialOrder } from "@/lib/commercial-order";
import { allocateBackordersFifo, cancelOrderQuantity, openQuantity, packingClaims } from "@/lib/order-allocation";
import { lockBusinessStock } from "@/lib/warehouse-access";

type Tx = Prisma.TransactionClient;
type Operator = Awaited<ReturnType<typeof channelAdministrator>>;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const eventDigest = ({ orderId, revision, status, order, providerIssue }: ChannelEvent) => digest({ orderId, revision, status, order, providerIssue });
const commercialHash = (order: SourceOrder) => digest(order);
const includeOrder = {
  sale: { select: { id: true, warehouseId: true, partyId: true, paidAmount: true } },
  order: { select: { id: true, warehouseId: true } },
  lines: { include: { saleItem: { include: { fulfillmentLine: true } } } },
} satisfies Prisma.ChannelOrderInclude;
type LinkedOrder = Prisma.ChannelOrderGetPayload<{ include: typeof includeOrder }>;
type Outcome = { status: "APPLIED" | "IGNORED" | "EXCEPTION"; code: string; message: string };

function normalize(event: ChannelEvent, channel: SalesChannel) {
  if (channel.connectionId && event.providerIssue) throw new ChannelError(event.providerIssue.code, event.providerIssue.message);
  const aliases = aliasSchema.parse(channel.statusAliases);
  const status = normalizedStatus.safeParse(Object.hasOwn(aliases, event.status) ? aliases[event.status] : event.status);
  if (!status.success) throw new ChannelError("STATUS", `Map source status ${event.status} before retrying`);
  return status.data;
}

export async function resolveSourceOrder(tx: Tx, channel: SalesChannel, actor: Operator, event: ChannelEvent) {
  if (!event.order) throw new ChannelError("SNAPSHOT", "A confirmed event needs a complete order snapshot");
  const order = event.order;
  const business = await tx.business.findUniqueOrThrow({ where: { id: actor.businessId }, select: { currency: true } });
  if (order.currency !== business.currency || !/^[A-Z]{3}$/.test(order.currency)) {
    throw new ChannelError("CURRENCY", `The source currency ${order.currency} must match business currency ${business.currency}. Send a corrected source revision`);
  }
  const customer = await tx.party.findFirst({
    where: { id: channel.customerId, businessId: actor.businessId, isActive: true, type: { in: ["CUSTOMER", "BOTH"] } },
    select: { id: true },
  });
  if (!customer) throw new ChannelError("CUSTOMER", "Select an active customer account for this channel");
  const location = await tx.channelLocation.findUnique({
    where: { channelId_externalLocationId: { channelId: channel.id, externalLocationId: order.locationId } },
  });
  if (location?.businessId !== actor.businessId) throw new ChannelError("LOCATION", `Map external location ${order.locationId} before retrying`);
  await channelWarehouse(tx, actor, location.warehouseId);
  const skuRecords = await tx.channelSku.findMany({
    where: { businessId: actor.businessId, channelId: channel.id, externalSku: { in: order.lines.map((line) => line.sku) } },
    include: { product: { select: { name: true, isActive: true, trackInventory: true } } },
  });
  const mapped = new Map(skuRecords.map((record) => [record.externalSku, record]));
  const lines = order.lines.map((line) => {
    const record = mapped.get(line.sku);
    if (!record?.product.isActive || !record.product.trackInventory) throw new ChannelError("SKU", `Map SKU ${line.sku} to an active tracked product before retrying`);
    return { ...line, productId: record.productId, productName: record.product.name, mode: "WAREHOUSE" as const, discount: line.discountRate };
  });
  if (new Set(lines.map((line) => line.productId)).size !== lines.length) {
    throw new ChannelError("SKU_COLLISION", "Each local product must appear on one external line. Correct the source lines or the mappings");
  }
  const total = lines.reduce((sum, line) => sum.plus(pricedQuantity({
    unitPrice: new Decimal(line.unitPrice), taxRate: new Decimal(line.taxRate), discount: new Decimal(line.discount),
    sourceAmounts: line.sourceAmounts,
  }, line.quantity).totalAmount), new Decimal(order.shippingAmount));
  if (!total.eq(order.declaredTotal)) throw new ChannelError("TOTAL", `The source total differs from SEED’s calculated total ${total.toFixed(2)}. Send a corrected source revision`);
  const address = order.shipping;
  return { order, warehouseId: location.warehouseId, lines, total: total.toFixed(2),
    shipTo: [address.name, address.line1, address.line2, address.city, address.region, address.postalCode, address.country].filter(Boolean).join(", ") };
}

export async function previewChannelOrder(tx: Tx, channel: SalesChannel, actor: Operator, event: ChannelEvent) {
  const status = normalize(event, channel);
  const previous = await tx.channelOrder.findUnique({
    where: { channelId_externalOrderId: { channelId: channel.id, externalOrderId: event.orderId } },
    select: { lastRevision: true, state: true },
  });
  const ignored = !!previous && event.revision < previous.lastRevision;
  if (status === "CANCELLED" || ignored) return { status, previous, ignored, warehouseId: null, total: null, lines: [] };
  const { warehouseId, total, lines } = await resolveSourceOrder(tx, channel, actor, event);
  return { status, previous, ignored, warehouseId, total, lines: lines.map(({ sku, quantity, productName }) => ({ sku, quantity, productName })) };
}

export async function enqueueFixtureEvent(tx: Tx, channel: SalesChannel, event: ChannelEvent) {
  if (channel.connectionId) throw new ChannelError("ACCESS", "Connected orders must come from their authorized adapter");
  if (event.providerIssue || event.order?.lines.some((line) => line.sourceAmounts)) {
    throw new ChannelError("ACCESS", "Exact provider amounts require an authorized provider connection");
  }
  const hash = eventDigest(event);
  const where = { channelId_externalEventId: { channelId: channel.id, externalEventId: event.eventId } };
  const previous = await tx.channelInbox.findUnique({ where });
  if (previous) {
    if (previous.businessId !== channel.businessId || previous.digest !== hash) {
      throw new ChannelError("EVENT_ID", "This event ID was already used with different data. Use a new event ID and revision for a correction");
    }
    return previous;
  }
  return tx.channelInbox.create({ data: { businessId: channel.businessId, channelId: channel.id,
    externalEventId: event.eventId, externalOrderId: event.orderId, revision: event.revision, digest: hash, payload: event },
  });
}

export async function enqueueShopifyEvent(tx: Tx, channel: Awaited<ReturnType<typeof managedChannel>>, input: {
  connectionId: string; generation: number; updatedAt: Date; snapshot: Prisma.InputJsonObject;
  event: Omit<ChannelEvent, "eventId" | "revision">;
}) {
  if (!channel.shopifySync || channel.queue.paused || channel.connectionId !== input.connectionId ||
      channel.connection?.status !== "ACTIVE" || channel.connection.generation !== input.generation) {
    throw new ChannelError("ACCESS", "The channel connection changed or was paused");
  }
  const { orderId } = input.event;
  const eventId = "shp:" + digest([orderId, input.updatedAt.toISOString(), input.event]);
  const prior = await tx.channelInbox.findUnique({ where: { channelId_externalEventId: { channelId: channel.id, externalEventId: eventId } } });
  if (prior) return prior;
  const scope = { channelId: channel.id, businessId: channel.businessId, externalOrderId: orderId };
  const newest = await tx.channelInbox.findFirst({
    where: { ...scope, providerUpdatedAt: { not: null },
      OR: [{ code: null }, { code: { notIn: ["SHOPIFY_TIMESTAMP_CONFLICT", "STALE"] } }] },
    orderBy: { providerUpdatedAt: "desc" }, select: { providerUpdatedAt: true },
  });
  const timestamp = newest?.providerUpdatedAt;
  const conflict = timestamp?.getTime() === input.updatedAt.getTime();
  const stale = timestamp && timestamp > input.updatedAt;
  const max = await tx.channelInbox.aggregate({ where: scope, _max: { revision: true } });
  const revision = (max._max.revision ?? 0) + 1;
  const event = channelEventSchema.parse({ ...input.event, eventId, revision });
  return tx.channelInbox.create({ data: {
    ...scope, externalEventId: eventId, revision, digest: eventDigest(event), payload: event, providerSnapshot: input.snapshot,
    providerUpdatedAt: input.updatedAt, ...(conflict ? { status: "EXCEPTION", code: "SHOPIFY_TIMESTAMP_CONFLICT",
      message: "Shopify returned different snapshots with the same timestamp. Rescan after Shopify assigns a newer revision." } :
      stale ? { status: "IGNORED", code: "STALE", message: "An older Shopify snapshot was skipped" } : {}),
  } });
}

function result(code: string, message: string, status: Outcome["status"] = "APPLIED"): Outcome {
  return { status, code, message };
}

async function requireUnsettledSale(tx: Tx, businessId: string, sale: NonNullable<LinkedOrder["sale"]>) {
  if (!sale.paidAmount.isZero() || await tx.issuedDocument.findFirst({
    where: { businessId, sourceType: "SALE", sourceId: sale.id, kind: "INVOICE" }, select: { id: true },
  })) throw new ChannelError("FINANCIAL_REVIEW", "This sale has a payment or issued invoice. Review the refund or document correction before applying a source change");
}

async function applyConfirmed(tx: Tx, actor: Operator, channel: SalesChannel, inbox: ChannelInbox, event: ChannelEvent, previous: LinkedOrder | null) {
  if (previous && previous.state !== "OPEN") throw new ChannelError("CANCELLED", "This order has a source cancellation. Use a new order ID for replacement demand");
  if (!event.order) throw new ChannelError("SNAPSHOT", "A confirmed event needs a complete order snapshot");
  if (previous?.snapshotDigest === commercialHash(event.order)) {
    await tx.channelOrder.update({ where: { id: previous.id }, data: { lastRevision: event.revision, lastDigest: inbox.digest, sourceStatus: event.status } });
    return result("UNCHANGED", "New revision has the same commercial snapshot", "IGNORED");
  }
  const { order, warehouseId, lines, shipTo } = await resolveSourceOrder(tx, channel, actor, event);
  const scope = { ...actor, warehouseId, operationId: "channel:" + inbox.id };
  const metadata = { externalLocationId: order.locationId, sourceStatus: event.status,
    lastRevision: event.revision, lastDigest: inbox.digest, snapshotDigest: commercialHash(order), currency: order.currency };
  if (!previous) {
    const { sale, order: fulfillment, items } = await createCommercialOrder(tx, scope, {
      customerId: channel.customerId, shipTo, saleDate: new Date(order.orderedAt),
      invoiceNumber: "CH-" + digest([actor.businessId, channel.id, event.orderId]), shippingAmount: order.shippingAmount, lines,
    });
    const link = await tx.channelOrder.create({ data: { ...metadata, businessId: actor.businessId,
      channelId: channel.id, externalOrderId: event.orderId, saleId: sale.id, orderId: fulfillment!.id },
    });
    await tx.channelOrderLine.createMany({ data: lines.map((line, index) => ({ orderLinkId: link.id, saleId: sale.id,
      saleItemId: items[index].id, externalLineId: line.lineId, externalSku: line.sku })) });
    await reconcileCommercialSale(tx, sale.id, scope.operationId);
    return result("CREATED", "Sale created and available units allocated");
  }

  const sale = previous.sale;
  if (!sale || previous.order?.warehouseId !== warehouseId || previous.externalLocationId !== order.locationId || sale.partyId !== channel.customerId) {
    throw new ChannelError("ROUTING", "An existing order keeps its original customer and location. Review replacement routing manually");
  }
  const orderId = previous.order.id;
  if (previous.lines.some((line) => (line.saleItem.fulfillmentLine?.fulfilled ?? 0) > 0) || await tx.warehousePackage.findFirst({
    where: { orderId, status: { in: ["DRAFT", "PACKED", "SHIPPED", "DELIVERED"] } }, select: { id: true },
  })) throw new ChannelError("FULFILLMENT_LOCKED", "This revision would change an order with an active package or dispatch. Review it in Packing & shipments");
  await requireUnsettledSale(tx, actor.businessId, sale);
  const incoming = new Map(lines.map((line) => [line.lineId, line]));
  for (const existing of previous.lines) {
    const row = existing.saleItem.fulfillmentLine;
    if (!row) throw new ChannelError("LINK", "Reconcile the fulfillment line before applying the update");
    const line = incoming.get(existing.externalLineId);
    if (line && (line.productId !== row.productId || line.sku !== existing.externalSku)) {
      throw new ChannelError("SKU_CHANGED", "An existing external line must keep its original mapped product and SKU");
    }
    const difference = (line?.quantity ?? 0) - (row.ordered - row.cancelled);
    const context = { ...scope, productId: row.productId };
    if (difference < 0) await cancelOrderQuantity(tx, context, row, -difference, 0);
    if (difference > 0) {
      await tx.fulfillmentOrderLine.update({ where: { id: row.id }, data: { ordered: { increment: difference } } });
      await allocateBackordersFifo(tx, context);
    }
    if (line) {
      await tx.saleItem.update({ where: { id: existing.saleItemId }, data: {
        quantity: { increment: Math.max(0, difference) }, unitPrice: line.unitPrice, taxRate: line.taxRate, discount: line.discount,
        sourceAmounts: line.sourceAmounts,
      } });
      incoming.delete(existing.externalLineId);
    }
  }
  for (const line of incoming.values()) {
    if (previous.lines.some((row) => row.saleItem.productId === line.productId)) {
      throw new ChannelError("SKU_CHANGED", "Reuse the original external line ID for an existing mapped product");
    }
    const item = await appendCommercialLine(tx, scope, sale.id, orderId, line);
    await tx.channelOrderLine.create({ data: { orderLinkId: previous.id, saleId: sale.id,
      saleItemId: item.id, externalLineId: line.lineId, externalSku: line.sku } });
  }
  await tx.sale.update({ where: { id: sale.id }, data: { shipTo, shippingAmount: order.shippingAmount, saleDate: new Date(order.orderedAt) } });
  await tx.channelOrder.update({ where: { id: previous.id }, data: metadata });
  await reconcileCommercialSale(tx, sale.id, scope.operationId);
  return result("UPDATED", "Source quantities and prices reconciled");
}

async function applyCancellation(tx: Tx, actor: Operator, channel: SalesChannel, inbox: ChannelInbox, event: ChannelEvent, previous: LinkedOrder | null) {
  const metadata = { sourceStatus: event.status, lastRevision: event.revision, lastDigest: inbox.digest };
  if (!previous) {
    await tx.channelOrder.create({ data: { ...metadata, businessId: actor.businessId, channelId: channel.id,
      externalOrderId: event.orderId, state: "CANCELLED" } });
    return result("TOMBSTONE", "Cancellation recorded before the original order arrived");
  }
  const warehouseId = previous.order?.warehouseId;
  if (!previous.sale || !warehouseId) {
    await tx.channelOrder.update({ where: { id: previous.id }, data: { ...metadata, state: "CANCELLED" } });
    return result("CANCELLED", "Cancellation already recorded");
  }
  await channelWarehouse(tx, actor, warehouseId);
  const lines = previous.lines.flatMap((entry) => entry.saleItem.fulfillmentLine ? [entry.saleItem.fulfillmentLine] : []);
  if (lines.length !== previous.lines.length) throw new ChannelError("LINK", "Reconcile the fulfillment links before applying cancellation");
  const claimed = await packingClaims(tx, lines.map((line) => line.id));
  const cancellations = lines.map((line) => ({ line, packed: claimed.get(line.id) ?? 0 }));
  if (cancellations.some(({ line, packed }) => openQuantity(line) > packed)) {
    if (channel.connectionId && cancellations.some(({ line, packed }) => packed > 0 || line.fulfilled > 0)) {
      await tx.channelOrder.update({ where: { id: previous.id }, data: { ...metadata, state: "CANCEL_PENDING" } });
      return result("SHOPIFY_CANCEL_REVIEW", "Unpack unshipped packages or reconcile the partially fulfilled cancellation in Shopify before retrying", "EXCEPTION");
    }
    try { await requireUnsettledSale(tx, actor.businessId, previous.sale); }
    catch (error) {
      if (!(error instanceof ChannelError) || error.code !== "FINANCIAL_REVIEW") throw error;
      await tx.channelOrder.update({ where: { id: previous.id }, data: { ...metadata, state: "CANCEL_PENDING" } });
      return result(error.code, error.message, "EXCEPTION");
    }
    for (const { line, packed } of cancellations) {
      const quantity = openQuantity(line) - packed;
      if (quantity > 0) await cancelOrderQuantity(tx, {
        ...actor, warehouseId, productId: line.productId, operationId: `channel:${inbox.id}:cancel:${line.cancelled}`,
      }, line, quantity, packed);
    }
    await reconcileCommercialSale(tx, previous.sale.id, `channel:${inbox.id}:cancel:${lines.reduce((sum, line) => sum + line.cancelled, 0)}`);
  }
  const packed = cancellations.some((line) => line.packed > 0);
  await tx.channelOrder.update({ where: { id: previous.id }, data: { ...metadata, state: packed ? "CANCEL_PENDING" : "CANCELLED" } });
  if (packed) return result("PACKED_REMAINDER", "Eligible units cancelled. Unpack or cancel the unshipped package, then retry", "EXCEPTION");
  return result("CANCELLED", "Cancelled remaining eligible units. Dispatched units stay recorded");
}

async function apply(tx: Tx, channel: SalesChannel, actor: Operator, inbox: ChannelInbox) {
  const event = channelEventSchema.parse(inbox.payload);
  if (inbox.providerUpdatedAt && await tx.channelInbox.findFirst({
    where: { businessId: inbox.businessId, channelId: channel.id, externalOrderId: event.orderId,
      providerUpdatedAt: { gt: inbox.providerUpdatedAt },
      OR: [{ code: null }, { code: { notIn: ["SHOPIFY_TIMESTAMP_CONFLICT", "STALE"] } }] }, select: { id: true },
  })) return result("STALE", "A newer Shopify snapshot is already in the inbox", "IGNORED");
  if (inbox.code === "SHOPIFY_TIMESTAMP_CONFLICT") throw new ChannelError("SHOPIFY_TIMESTAMP_CONFLICT", "Fetch Shopify’s next updated revision before retrying this conflict");
  const previous = await tx.channelOrder.findUnique({ where: {
    channelId_externalOrderId: { channelId: channel.id, externalOrderId: event.orderId },
  }, include: includeOrder });
  if (previous && event.revision < previous.lastRevision) return result("STALE", "An earlier source revision was skipped", "IGNORED");
  if (previous && event.revision === previous.lastRevision) {
    if (inbox.digest !== previous.lastDigest) throw new ChannelError("REVISION_CONFLICT", "This revision conflicts with the applied snapshot. Send a higher revision");
    if (previous.state !== "CANCEL_PENDING") return result("DUPLICATE", "This source revision was already applied", "IGNORED");
  }
  const status = normalize(event, channel);
  return status === "CONFIRMED" ? applyConfirmed(tx, actor, channel, inbox, event, previous) : applyCancellation(tx, actor, channel, inbox, event, previous);
}

export async function processChannelInbox(db: PrismaClient, businessId: string, channelId: string, id: string) {
  const where = { id, businessId, channelId };
  try {
    return await db.$transaction(async (tx) => {
      await lockBusinessStock(tx, businessId);
      const inbox = await tx.channelInbox.findFirstOrThrow({ where });
      if (inbox.status !== "PENDING") return inbox;
      const channel = await managedChannel(tx, businessId, channelId);
      if (channel.queue.paused || (channel.connection && channel.connection.status !== "ACTIVE")) return inbox;
      if (!channel.connectionId) requireFixtureChannel();
      const actor = await channelAdministrator(tx, businessId, channel.operatorAuthId);
      const outcome = await apply(tx, channel, actor, inbox);
      return tx.channelInbox.update({ where: { id }, data: { ...outcome, attempts: { increment: 1 }, processedAt: new Date() } });
    }, { timeout: 20_000 });
  } catch (error) {
    if (error instanceof Error && error.message === "Cancel fewer units or arrange a customer refund first") {
      error = new ChannelError("FINANCIAL_REVIEW", "Review the customer refund before retrying");
    }
    const failure = error instanceof ChannelError ? error :
      new ChannelError("PROCESSING", "The event could not be applied. Review inventory, ledger accounts and linked records, then retry");
    await db.channelInbox.updateMany({ where: { ...where, status: "PENDING" }, data: {
      status: "EXCEPTION", code: failure.code, message: failure.message, attempts: { increment: 1 }, processedAt: new Date(),
    } });
    return db.channelInbox.findFirstOrThrow({ where });
  }
}
