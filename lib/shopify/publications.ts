import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import prisma from "@/prisma/client";
import { ConnectionError } from "@/lib/connections/errors";
import type { ProviderCredential } from "@/lib/connections/provider";
import { captureConnectionWork, runConnectionWork } from "@/lib/connections/registry";
import { gid, ShopifyError, shopifyGraph } from "@/lib/shopify/client";
import { pageInfo } from "@/lib/shopify/orders";
import type { JobResult } from "@/lib/integration-worker";
import { managedChannel } from "@/lib/channels/access";

type Tx = Prisma.TransactionClient;
type Channel = Awaited<ReturnType<typeof managedChannel>>;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const inventory = z.object({ productVariant: z.object({ inventoryItem: z.object({
  id: gid("InventoryItem"), tracked: z.boolean(),
  inventoryLevel: z.object({ quantities: z.array(z.object({ name: z.string(), quantity: z.number().int() })) }).nullable(),
}) }).nullable() });
const inventoryResult = z.object({ inventorySetQuantities: z.object({
  inventoryAdjustmentGroup: z.object({ changes: z.array(z.object({ name: z.string(), quantityAfterChange: z.number().int().nullable() })) }).nullable(),
  userErrors: z.array(z.object({ code: z.string().nullable() })),
}) });
export const INVENTORY_QUERY = `query SeedInventory($variant: ID!, $location: ID!) {
  productVariant(id: $variant) { inventoryItem { id tracked inventoryLevel(locationId: $location) { quantities(names: ["available"]) { name quantity } } } }
}`;
export const INVENTORY_MUTATION = `mutation SeedStock($input: InventorySetQuantitiesInput!, $key: String!) {
  inventorySetQuantities(input: $input) @idempotent(key: $key) {
    inventoryAdjustmentGroup { changes { name quantityAfterChange } }
    userErrors { code }
  }
}`;

export async function publishShopifyStock(businessId: string, credential: ProviderCredential, packet: {
  variant: string; location: string; quantity: number; eventId: string;
}): Promise<JobResult> {
  const variant = gid("ProductVariant").parse(packet.variant);
  const location = gid("Location").parse(packet.location);
  const { productVariant } = await shopifyGraph(businessId, credential, INVENTORY_QUERY, { variant, location }, inventory);
  const item = productVariant?.inventoryItem;
  const current = item?.inventoryLevel?.quantities.find((quantity) => quantity.name === "available")?.quantity;
  if (!item?.tracked || current === undefined) return { outcome: "fail", code: "SHOPIFY_INVENTORY_MAPPING" };
  if (current === packet.quantity) return { outcome: "success", code: "SHOPIFY_STOCK_CURRENT" };
  const { inventorySetQuantities: updated } = await shopifyGraph(businessId, credential, INVENTORY_MUTATION, {
    key: hash([packet.eventId, item.id, location, current, packet.quantity]),
    input: { name: "available", reason: "correction", referenceDocumentUri: "gid://seed/ChannelInventory/" + packet.eventId,
      quantities: [{ inventoryItemId: item.id, locationId: location, quantity: packet.quantity, changeFromQuantity: current }] },
  }, inventoryResult);
  if (updated.userErrors.some(({ code }) => code === "CHANGE_FROM_QUANTITY_STALE")) return { outcome: "retry", code: "SHOPIFY_QUANTITY_CHANGED" };
  if (updated.userErrors.length || !updated.inventoryAdjustmentGroup?.changes.some((change) =>
    change.name === "available" && change.quantityAfterChange === packet.quantity)) {
    return { outcome: "fail", code: "SHOPIFY_INVENTORY_REJECTED" };
  }
  return { outcome: "success", code: "SHOPIFY_STOCK_PUBLISHED" };
}

const line = z.object({ id: gid("FulfillmentOrderLineItem"), remainingQuantity: z.number().int().nonnegative(), lineItem: z.object({ id: gid("LineItem") }) });
const remoteShipment = z.object({
  id: gid("Fulfillment"), status: z.string(), location: z.object({ id: gid("Location") }).nullable(),
  trackingInfo: z.array(z.object({ company: z.string().nullable(), number: z.string().nullable() })),
});
const fulfillmentDetail = remoteShipment.extend({
  fulfillmentLineItems: z.object({ nodes: z.array(z.object({ quantity: z.number().int().positive(), lineItem: z.object({ id: gid("LineItem") }) })), pageInfo }),
});
const shipmentOrder = z.object({ order: z.object({
  fulfillments: z.array(remoteShipment), fulfillmentsCount: z.object({ count: z.number().int().nonnegative(), precision: z.string() }).nullable(),
  fulfillmentOrders: z.object({ pageInfo, nodes: z.array(z.object({
    id: gid("FulfillmentOrder"), status: z.string(),
    assignedLocation: z.object({ location: z.object({ id: gid("Location") }).nullable() }),
    lineItems: z.object({ nodes: z.array(line), pageInfo }),
  })) }),
}).nullable() });
export const SHIPMENT_QUERY = `query SeedShipment($id: ID!) {
  order(id: $id) {
    fulfillmentsCount { count precision }
    fulfillments(first: 21) {
      id status location { id } trackingInfo { company number }
    }
    fulfillmentOrders(first: 11) {
      pageInfo { hasNextPage endCursor }
      nodes { id status assignedLocation { location { id } }
        lineItems(first: 31) { nodes { id remainingQuantity lineItem { id } } pageInfo { hasNextPage endCursor } }
      }
    }
  }
}`;
export const FULFILLMENT_DETAIL = `query SeedFulfillmentProof($id: ID!) {
  node(id: $id) { ... on Fulfillment {
    id status location { id } trackingInfo { company number }
    fulfillmentLineItems(first: 31) { nodes { quantity lineItem { id } } pageInfo { hasNextPage endCursor } }
  } }
}`;
export const FULFILL = `mutation SeedFulfill($fulfillment: FulfillmentInput!) {
  fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { id status } userErrors { field } }
}`;
export const TRACK = `mutation SeedTracking($id: ID!, $tracking: FulfillmentTrackingInput!) {
  fulfillmentTrackingInfoUpdate(fulfillmentId: $id, trackingInfoInput: $tracking, notifyCustomer: false) {
    fulfillment { id status } userErrors { field }
  }
}`;
const mutation = z.object({
  fulfillment: z.object({ id: gid("Fulfillment"), status: z.string() }).nullable(),
  userErrors: z.array(z.object({ field: z.array(z.string()).nullable().optional() })),
});
const shipmentPacket = z.object({
  externalOrderId: gid("Order"), locationId: gid("Location"), shipmentId: z.string(),
  items: z.array(z.object({ lineId: gid("LineItem"), shipped: z.number().int().positive() })).min(1),
});
type ShipmentPacket = z.infer<typeof shipmentPacket>;
type ShipmentOrder = NonNullable<z.infer<typeof shipmentOrder>["order"]>;

export function shipmentGroups(order: ShipmentOrder, packet: ShipmentPacket) {
  if (order.fulfillmentOrders.pageInfo.hasNextPage) return null;
  const groups = order.fulfillmentOrders.nodes.filter(({ status, assignedLocation }) =>
    ["OPEN", "IN_PROGRESS"].includes(status) && assignedLocation.location?.id === packet.locationId);
  if (groups.some((group) => group.lineItems.pageInfo.hasNextPage)) return null;
  const remaining = new Map(packet.items.map((item) => [item.lineId, item.shipped]));
  const result = groups.flatMap((group) => {
    const items = group.lineItems.nodes.flatMap((row) => {
      const quantity = Math.min(row.remainingQuantity, remaining.get(row.lineItem.id) ?? 0);
      if (!quantity) return [];
      remaining.set(row.lineItem.id, remaining.get(row.lineItem.id)! - quantity);
      return [{ id: row.id, quantity }];
    });
    return items.length ? [{ fulfillmentOrderId: group.id, fulfillmentOrderLineItems: items }] : [];
  });
  return [...remaining.values()].every((quantity) => !quantity) && result.length ? result : null;
}

function exactMatch(remote: z.infer<typeof fulfillmentDetail>, packet: ShipmentPacket, tracking: string) {
  if (remote.status !== "SUCCESS" || remote.location?.id !== packet.locationId || remote.fulfillmentLineItems.pageInfo.hasNextPage ||
      !remote.trackingInfo.some((item) => item.number === tracking)) return false;
  const quantities = new Map<string, number>();
  for (const item of remote.fulfillmentLineItems.nodes) quantities.set(item.lineItem.id, (quantities.get(item.lineItem.id) ?? 0) + item.quantity);
  return quantities.size === packet.items.length && packet.items.every((item) => quantities.get(item.lineId) === item.shipped);
}

export async function publishShopifyShipment(businessId: string, credential: ProviderCredential, channelId: string, packet: ShipmentPacket, tracking: { number: string; company: string }): Promise<JobResult> {
  const { order } = await shopifyGraph(businessId, credential, SHIPMENT_QUERY, { id: packet.externalOrderId }, shipmentOrder);
  if (!order || order.fulfillments.length > 20 || (order.fulfillmentsCount &&
      (order.fulfillmentsCount.precision !== "EXACT" || order.fulfillments.length < order.fulfillmentsCount.count))) {
    return { outcome: "fail", code: "SHOPIFY_SHIPMENT_REVIEW" };
  }
  const where = { channelId_packageId: { channelId, packageId: packet.shipmentId } };
  const marker = await prisma.shopifyShipment.findUnique({ where });
  if (marker && marker.businessId !== businessId) return { outcome: "fail", code: "CHANNEL_EXPORT_SCOPE" };
  const remote = marker?.fulfillmentId ? order.fulfillments.find((item) => item.id === marker.fulfillmentId && item.status === "SUCCESS") : null;
  if (marker?.fulfillmentId && !remote) return { outcome: "fail", code: "SHOPIFY_SHIPMENT_REVIEW" };
  const initialTracking = marker?.initialTracking ?? tracking.number;
  let recovered = remote;
  if (!recovered) {
    const candidates = order.fulfillments.filter((item) => item.status === "SUCCESS" && item.location?.id === packet.locationId &&
      item.trackingInfo.some((info) => info.number === initialTracking));
    if (candidates.length > 1) return { outcome: "fail", code: "SHOPIFY_SHIPMENT_REVIEW" };
    if (candidates[0]) {
      const { node } = await shopifyGraph(businessId, credential, FULFILLMENT_DETAIL,
        { id: candidates[0].id }, z.object({ node: fulfillmentDetail.nullable() }));
      if (!node || !exactMatch(node, packet, initialTracking)) return { outcome: "fail", code: "SHOPIFY_SHIPMENT_REVIEW" };
      recovered = node;
    }
  }
  if (recovered) {
    const other = await prisma.shopifyShipment.findFirst({ where: { channelId, businessId, fulfillmentId: recovered.id, packageId: { not: packet.shipmentId } } });
    if (other) return { outcome: "fail", code: "SHOPIFY_SHIPMENT_REVIEW" };
    await prisma.shopifyShipment.upsert({
      where, create: { businessId, channelId, packageId: packet.shipmentId, initialTracking: tracking.number, fulfillmentId: recovered.id, state: "VERIFIED" },
      update: { fulfillmentId: recovered.id, state: "VERIFIED" },
    });
    if (recovered.trackingInfo.some((item) => item.number === tracking.number && item.company === tracking.company)) {
      return { outcome: "success", code: "SHOPIFY_SHIPMENT_CURRENT" };
    }
    const { fulfillmentTrackingInfoUpdate: revised } = await shopifyGraph(businessId, credential, TRACK,
      { id: recovered.id, tracking }, z.object({ fulfillmentTrackingInfoUpdate: mutation }));
    return revised.fulfillment?.id === recovered.id && !revised.userErrors.length
      ? { outcome: "success", code: "SHOPIFY_TRACKING_UPDATED" } : { outcome: "fail", code: "SHOPIFY_SHIPMENT_REJECTED" };
  }
  // fulfillmentCreate lacks a request idempotency key. A committed intent survives a worker crash or lost response.
  if (marker?.state === "SUBMITTING") return { outcome: "fail", code: "SHOPIFY_SHIPMENT_REVIEW" };
  const groups = shipmentGroups(order, packet);
  if (!groups) return { outcome: "fail", code: "SHOPIFY_FULFILLMENT_MAPPING" };
  await prisma.shopifyShipment.upsert({
    where, create: { businessId, channelId, packageId: packet.shipmentId, initialTracking: tracking.number, state: "SUBMITTING" },
    update: { state: "SUBMITTING", initialTracking: tracking.number },
  });
  const { fulfillmentCreate: created } = await shopifyGraph(businessId, credential, FULFILL,
    { fulfillment: { lineItemsByFulfillmentOrder: groups, trackingInfo: tracking, notifyCustomer: false } }, z.object({ fulfillmentCreate: mutation }));
  if (!created.fulfillment && created.userErrors.length) {
    await prisma.shopifyShipment.update({ where, data: { state: "REJECTED" } });
    return { outcome: "fail", code: "SHOPIFY_SHIPMENT_REJECTED" };
  }
  if (!created.fulfillment || created.fulfillment.status !== "SUCCESS") return { outcome: "fail", code: "SHOPIFY_SHIPMENT_REVIEW" };
  await prisma.shopifyShipment.update({ where, data: { state: "VERIFIED", fulfillmentId: created.fulfillment.id } });
  return { outcome: "success", code: "SHOPIFY_SHIPMENT_PUBLISHED" };
}

export async function publishConnectedJob(tx: Tx, channel: Channel, event: {
  id: string; entityId: string; orderId: string; warehouseId: string; payload: Prisma.JsonValue | null;
}, kind: string): Promise<JobResult> {
  const state = channel.shopifySync;
  const businessId = channel.businessId;
  if (!state || !channel.connectionId) return { outcome: "fail", code: "CHANNEL_EXPORT_SCOPE" };
  const inventoryJob = kind === "CHANNEL_INVENTORY";
  if (!(inventoryJob ? state.inventoryOn : state.shipmentsOn)) return { outcome: "fail", code: "SHOPIFY_WRITES_DISABLED" };
  try {
    const reference = await captureConnectionWork({ businessId, connectionId: channel.connectionId,
      capability: inventoryJob ? "shopify:inventory" : "shopify:fulfillment" });
    if (inventoryJob) {
      if (!state.watermark || Date.now() - state.watermark.getTime() > 5 * 60000 ||
          await tx.channelInbox.findFirst({ where: { businessId, channelId: channel.id,
            status: { in: ["PENDING", "EXCEPTION"] }, providerUpdatedAt: { not: null } }, select: { id: true } })) {
        return { outcome: "retry", code: "SHOPIFY_INBOX_BEHIND", retryAfterMs: 60000 };
      }
      const payload = z.object({ sku: gid("ProductVariant"), locationId: gid("Location"), quantity: z.number().int().nonnegative() }).parse(event.payload);
      return runConnectionWork(reference, (_, credential) => publishShopifyStock(businessId, credential,
        { variant: payload.sku, location: payload.locationId, quantity: payload.quantity, eventId: event.id }))
        .catch(shopifyPublicationError);
    }
    const parsed = shipmentPacket.safeParse(event.payload);
    if (!parsed.success) return { outcome: "fail", code: "SHOPIFY_FULFILLMENT_MAPPING" };
    const packet = parsed.data;
    const linked = await tx.channelOrder.findFirst({ where: {
      channelId: channel.id, businessId, orderId: event.orderId,
      externalOrderId: packet.externalOrderId, externalLocationId: packet.locationId,
    }, select: { id: true } });
    if (!linked) return { outcome: "fail", code: "CHANNEL_EXPORT_SCOPE" };
    const parcel = await tx.warehousePackage.findFirst({ where: {
      id: packet.shipmentId, businessId, warehouseId: event.warehouseId, orderId: event.orderId, status: { in: ["SHIPPED", "DELIVERED"] },
    }, include: { shipment: true } });
    if (!parcel?.shipment) return { outcome: "fail", code: "SHOPIFY_USE_PACKAGE" };
    const localMapping = await tx.channelLocation.findUnique({
      where: { channelId_externalLocationId: { channelId: channel.id, externalLocationId: packet.locationId } },
    });
    if (localMapping?.warehouseId !== event.warehouseId) return { outcome: "fail", code: "SHOPIFY_FULFILLMENT_MAPPING" };
    const tracking = { number: parcel.shipment.tracking, company: parcel.shipment.carrier };
    return runConnectionWork(reference, (_, credential) => publishShopifyShipment(businessId, credential, channel.id, packet, tracking))
      .catch(shopifyPublicationError);
  } catch (error) { return shopifyPublicationError(error); }
}

function shopifyPublicationError(error: unknown): JobResult {
  if (error instanceof z.ZodError) return { outcome: "fail", code: "SHOPIFY_MAPPING" };
  if (error instanceof ConnectionError) {
    const retryAfterMs = error instanceof ShopifyError ? error.retryAfterMs : undefined;
    return { outcome: ["TEMPORARY", "RATE_LIMITED"].includes(error.code) ? "retry" : "fail", code: error.code, retryAfterMs };
  }
  throw error;
}
