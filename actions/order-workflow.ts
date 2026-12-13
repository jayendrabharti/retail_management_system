"use server";

import type { Prisma } from "@prisma/client";
import { z } from "zod";
import prisma from "@/prisma/client";
import { currentWarehouseActor } from "@/lib/current-warehouse-access";
import {
  warehouseScope,
  type WarehouseActor, type WarehousePermission,
} from "@/lib/warehouse-access";
import { recordWarehouseOperation, withWarehouseLock } from "@/lib/warehouse-workflow-write";
import { appendIntegrationEvent } from "@/lib/integration-events";
import { reconcileCommercialSale } from "@/lib/commercial-money";
import { applyPhysicalStockOperation, changeOrderReservation } from "@/lib/stock-operation";
import { allocateBackordersFifo, cancelOrderQuantity, dispatchOrderLine, openQuantity, packingClaims, previewAllocation, recordAllocationEvent, requireOpenChannelFulfillment } from "@/lib/order-allocation";
import { queueChannelShipment } from "@/lib/channels/publications";
import { saveInitialTags } from "@/lib/reporting-tag-store";
import { tagSelection } from "@/lib/reporting-tags";

const id = z.string().trim().min(1).max(160);
const units = z.number().int("Enter a whole quantity").positive("Enter a positive quantity").max(1_000_000);
const operation = z.object({ warehouseId: id, operationId: z.string().uuid() });
const orderLines = z.array(z.object({ productId: id, quantity: units })).min(1, "Add an order line").max(30)
  .refine((rows) => new Set(rows.map((row) => row.productId)).size === rows.length, "Use each product once per order");
const promisedDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid promised date").refine((value) => {
  const date = new Date(value + "T00:00:00Z");
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value && value >= "0001-01-01";
}, "Enter a valid promised date");
const fulfillmentInput = operation.extend({ lines: orderLines, customerId: id.optional(), promisedOn: promisedDate.optional(), tagValueIds: tagSelection.optional() });
const replenishmentInput = operation.extend({ lines: orderLines, supplierId: id.optional(), tagValueIds: tagSelection.optional() });
const lineQuantity = operation.extend({ lineId: id, quantity: units });
const changeLine = z.discriminatedUnion("change", [
  lineQuantity.extend({ change: z.literal("dispatch") }),
  lineQuantity.extend({ change: z.literal("cancel") }),
  lineQuantity.extend({ change: z.literal("release") }),
  lineQuantity.extend({ change: z.literal("override"), reason: z.string().trim().min(3, "Give a reason for the override").max(300) }),
  operation.extend({ lineId: id, change: z.literal("resume") }),
]);
const changePromise = operation.extend({ orderId: id, promisedOn: promisedDate.nullable() });
const allocateInput = operation.extend({ productId: id });

type Operation = z.infer<typeof operation> & { lineId?: string; quantity?: number };
type Tx = Prisma.TransactionClient;

function message(error: unknown) {
  if (error instanceof z.ZodError) return error.issues[0].message;
  if (error instanceof Error && !("code" in error) && !error.name.startsWith("PrismaClient")) return error.message;
  console.error(error);
  return "The request could not be completed. Retry using the same values.";
}

async function write<T extends Operation>(
  schema: z.ZodType<T>, input: unknown, kind: string, permission: WarehousePermission,
  apply: (tx: Tx, actor: WarehouseActor, data: T) => Promise<string>,
) {
  try {
    const data = schema.parse(input);
    return await recordWarehouseOperation(data, kind, permission, apply, (actor) => {
      if (!actor.isAdmin && kind === "change-line" && "change" in data && data.change === "override") {
        throw new Error("Only a business administrator can override FIFO");
      }
      if (!actor.isAdmin && (("customerId" in data && data.customerId) || ("supplierId" in data && data.supplierId))) {
        throw new Error("Only a business administrator can link a customer or supplier");
      }
    });
  } catch (error) {
    return { id: null, applied: false, error: message(error) };
  }
}

async function requireProducts(tx: Tx, businessId: string, ids: string[]) {
  const count = await tx.product.count({ where: { businessId, id: { in: ids }, isActive: true, trackInventory: true } });
  if (count !== ids.length) throw new Error("A tracked product was not found in this business");
}

async function requireParty(tx: Tx, actor: WarehouseActor, partyId: string | undefined, type: "CUSTOMER" | "SUPPLIER") {
  if (!partyId) return;
  if (!actor.isAdmin) throw new Error("Only a business administrator can link a customer or supplier");
  const party = await tx.party.findFirst({
    where: { id: partyId, businessId: actor.businessId, isActive: true, type: { in: [type, "BOTH"] } },
    select: { id: true },
  });
  if (!party) throw new Error("Customer or supplier not found in this business");
}

export async function confirmFulfillmentOrderAction(input: z.infer<typeof fulfillmentInput>) {
  return write(fulfillmentInput, input, "confirm", "canPack", async (tx, actor, data) => {
    await requireProducts(tx, actor.businessId, data.lines.map((line) => line.productId));
    await requireParty(tx, actor, data.customerId, "CUSTOMER");
    const order = await tx.fulfillmentOrder.create({
      data: {
        businessId: actor.businessId, warehouseId: data.warehouseId, customerId: data.customerId,
        confirmedAt: new Date(),
        promisedOn: data.promisedOn ? new Date(data.promisedOn + "T00:00:00Z") : null,
        lines: { createMany: { data: data.lines.map((line) => ({
          productId: line.productId, ordered: line.quantity,
        })) } },
      },
    });
    await saveInitialTags(tx, actor, "FULFILLMENT_ORDER", order.id, data.tagValueIds, data.operationId);
    for (const line of data.lines) {
      await allocateBackordersFifo(tx, { ...actor, ...data, productId: line.productId });
    }
    await appendIntegrationEvent(tx, {
      businessId: actor.businessId, warehouseId: data.warehouseId, operationId: data.operationId,
      type: "order.confirmed", entityId: order.id, orderId: order.id,
    });
    return order.id;
  });
}

export async function createReplenishmentOrderAction(input: z.infer<typeof replenishmentInput>) {
  return write(replenishmentInput, input, "open-replenishment", "canReceive", async (tx, actor, data) => {
    await requireProducts(tx, actor.businessId, data.lines.map((line) => line.productId));
    await requireParty(tx, actor, data.supplierId, "SUPPLIER");
    const order = await tx.replenishmentOrder.create({
      data: {
        businessId: actor.businessId, warehouseId: data.warehouseId, supplierId: data.supplierId,
        lines: { createMany: { data: data.lines.map((line) => ({
          productId: line.productId, ordered: line.quantity,
        })) } },
      },
    });
    await saveInitialTags(tx, actor, "REPLENISHMENT_ORDER", order.id, data.tagValueIds, data.operationId);
    return order.id;
  });
}

export async function postReplenishmentReceiptAction(input: z.infer<typeof lineQuantity>) {
  return write(lineQuantity, input, "receipt", "canReceive", async (tx, actor, data) => {
    const line = await tx.replenishmentOrderLine.findFirst({
      where: { id: data.lineId, businessId: actor.businessId, order: { warehouseId: data.warehouseId } },
    });
    if (!line) throw new Error("Replenishment line not found or access denied. Historical purchases cannot be received here.");
    if (data.quantity > line.ordered - line.received) throw new Error("Receipt exceeds the quantity still due");
    const context = { ...actor, ...data, productId: line.productId };
    const stock = await applyPhysicalStockOperation(tx, {
      ...context, operationId: `replenishment:${data.operationId}`,
      quantityDelta: data.quantity, reference: line.orderId,
    });
    if (!stock.applied) throw new Error("Receipt history needs reconciliation");
    await tx.replenishmentOrderLine.update({ where: { id: line.id }, data: { received: { increment: data.quantity } } });
    await allocateBackordersFifo(tx, context);
    return line.orderId;
  });
}

export async function updateFulfillmentLineAction(input: z.infer<typeof changeLine>) {
  return write(changeLine, input, "change-line", "canPack", async (tx, actor, data) => {
    const line = await tx.fulfillmentOrderLine.findFirst({
      where: { id: data.lineId, businessId: actor.businessId, order: { warehouseId: data.warehouseId } },
      include: { saleItem: { select: { saleId: true, sale: { select: { warehouseId: true } } } } },
    });
    if (!line) throw new Error("Fulfillment line not found or access denied. Historical sales cannot be dispatched here.");
    const context = { ...actor, ...data, productId: line.productId };
    const open = openQuantity(line);
    if (open <= 0) throw new Error("This order line is closed");
    const claimed = (await packingClaims(tx, [line.id])).get(line.id) ?? 0;
    const protectClaims = (quantity: number) => {
      if (claimed > 0 && quantity > line.allocated - claimed) {
        throw new Error("Some allocated units are packed. Ship, unpack, or cancel the package in Packing & shipments");
      }
    };

    if (data.change === "dispatch") {
      if (await tx.channelOrder.findFirst({ where: { businessId: actor.businessId, orderId: line.orderId,
        channel: { shopifySync: { isNot: null } } }, select: { id: true } })) {
        throw new Error("Dispatch Shopify orders from Packing & shipments so tracking can be exported");
      }
      protectClaims(data.quantity);
      await dispatchOrderLine(tx, context, line, data.quantity, line.orderId, `dispatch:${data.operationId}`);
      await queueChannelShipment(tx, { ...context, orderId: line.orderId }, { lineId: line.id });
    } else if (data.change === "cancel") {
      if (line.saleItem?.sale.warehouseId && !actor.isAdmin) throw new Error("A business administrator must cancel a billed line");
      await cancelOrderQuantity(tx, context, line, data.quantity, claimed);
      if (line.saleItem?.sale.warehouseId) await reconcileCommercialSale(tx, line.saleItem.saleId, data.operationId);
    } else if (data.change === "release") {
      if (data.quantity > line.allocated) throw new Error("Release exceeds the units allocated to this order");
      protectClaims(data.quantity);
      await changeOrderReservation(tx, context, -data.quantity);
      await tx.fulfillmentOrderLine.update({ where: { id: line.id }, data: {
        allocated: { decrement: data.quantity }, onHold: true,
      } });
      await recordAllocationEvent(tx, context, line.id, "RELEASE", data.quantity, "Line placed on allocation hold");
      await allocateBackordersFifo(tx, context);
    } else if (data.change === "resume") {
      await requireOpenChannelFulfillment(tx, actor.businessId, line.orderId);
      if (!line.onHold) throw new Error("This line is already eligible for FIFO");
      await tx.fulfillmentOrderLine.update({ where: { id: line.id }, data: { onHold: false } });
      await recordAllocationEvent(tx, context, line.id, "RESUME", 0);
      await allocateBackordersFifo(tx, context);
    } else {
      await requireOpenChannelFulfillment(tx, actor.businessId, line.orderId);
      if (line.onHold) throw new Error("Resume the line before overriding FIFO");
      if (data.quantity > open - line.allocated) throw new Error("Override exceeds this line's outstanding demand");
      await changeOrderReservation(tx, context, data.quantity);
      await tx.fulfillmentOrderLine.update({ where: { id: line.id }, data: { allocated: { increment: data.quantity } } });
      await recordAllocationEvent(tx, context, line.id, "OVERRIDE", data.quantity, data.reason);
    }
    return line.orderId;
  });
}

export async function updatePromisedDateAction(input: z.infer<typeof changePromise>) {
  return write(changePromise, input, "promise", "canPack", async (tx, actor, data) => {
    const order = await tx.fulfillmentOrder.findFirst({
      where: { id: data.orderId, businessId: actor.businessId, warehouseId: data.warehouseId },
      select: { id: true, lines: { select: { ordered: true, fulfilled: true, cancelled: true } } },
    });
    if (!order) throw new Error("Order not found or access denied");
    if (!order.lines.some((line) => openQuantity(line) > 0)) throw new Error("This order is closed");
    await tx.fulfillmentOrder.update({ where: { id: order.id }, data: {
      promisedOn: data.promisedOn ? new Date(data.promisedOn + "T00:00:00Z") : null,
    } });
    return order.id;
  });
}

export async function allocateAvailableStockAction(input: z.infer<typeof allocateInput>) {
  return write(allocateInput, input, "fifo", "canPack", async (tx, actor, data) => {
    await requireProducts(tx, actor.businessId, [data.productId]);
    await allocateBackordersFifo(tx, { ...actor, ...data });
    return data.productId;
  });
}

export async function previewOrderAllocationAction(input: { warehouseId: string; productId: string; incoming?: number }) {
  try {
    const data = z.object({ warehouseId: id, productId: id, incoming: units.optional() }).parse(input);
    const plan = await withWarehouseLock(data.warehouseId, data.incoming ? "canReceive" : "canView", async (tx, actor) => {
      await requireProducts(tx, actor.businessId, [data.productId]);
      return previewAllocation(tx, { ...actor, ...data }, data.incoming);
    });
    return { data: plan, error: null };
  } catch (error) {
    return { data: null, error: message(error) };
  }
}

export async function getOrderWorkflowAction(selected?: string) {
  try {
    const warehouseId = id.optional().parse(selected);
    const actor = await currentWarehouseActor();
    const scope = warehouseScope(actor);
    const warehouses = await prisma.warehouse.findMany({
      where: scope, orderBy: { code: "asc" },
      select: {
        id: true, name: true, code: true,
        grants: { where: { memberId: actor.memberId ?? "" }, select: { canPack: true, canReceive: true } },
      },
    });
    if (warehouseId && !warehouses.some((row) => row.id === warehouseId)) throw new Error("Warehouse not found or access denied");
    const target = warehouses.find((row) => row.id === warehouseId) ?? warehouses[0];
    const canPack = !!target && (actor.isAdmin || !!target.grants[0]?.canPack);
    const canReceive = !!target && (actor.isAdmin || !!target.grants[0]?.canReceive);
    const where = { businessId: actor.businessId, warehouseId: target?.id, warehouse: scope };
    const [orders, purchases, products, parties, receipts] = target ? await Promise.all([
      prisma.fulfillmentOrder.findMany({
        where, orderBy: { number: "asc" },
        select: {
          id: true, number: true, confirmedAt: true, promisedOn: true, payment: true,
          customer: actor.isAdmin ? { select: { name: true } } : false,
          lines: { orderBy: { id: "asc" }, include: {
            product: { select: { name: true, sku: true } },
            events: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 20 },
          } },
        },
      }),
      prisma.replenishmentOrder.findMany({
        where, orderBy: { number: "desc" },
        select: {
          id: true, number: true, createdAt: true, payment: true,
          supplier: actor.isAdmin ? { select: { name: true } } : false,
          lines: { orderBy: { id: "asc" }, include: { product: { select: { name: true, sku: true } } } },
        },
      }),
      prisma.product.findMany({
        where: { businessId: actor.businessId, isActive: true, trackInventory: true },
        select: { id: true, name: true, sku: true }, orderBy: { name: "asc" },
      }),
      actor.isAdmin ? prisma.party.findMany({
        where: { businessId: actor.businessId, isActive: true },
        select: { id: true, name: true, type: true }, orderBy: { name: "asc" },
      }) : [],
      prisma.warehouseWorkflowOperation.findMany({
        where: { ...where, kind: "receipt" }, orderBy: [{ createdAt: "desc" }, { operationId: "desc" }],
        select: { operationId: true, entityId: true, lineId: true, quantity: true, createdAt: true },
      }),
    ]) : [[], [], [], [], []];
    const claims = await packingClaims(prisma, orders.flatMap((order) => order.lines.map((line) => line.id)));
    const ordersWithClaims = orders.map((order) => ({ ...order,
      lines: order.lines.map((line) => ({ ...line, packed: claims.get(line.id) ?? 0 })),
    }));
    return { data: { warehouses, warehouseId: target?.id, canPack, canReceive, isAdmin: actor.isAdmin, orders: ordersWithClaims, purchases, products, parties, receipts }, error: null };
  } catch (error) {
    return { data: null, error: message(error) };
  }
}
