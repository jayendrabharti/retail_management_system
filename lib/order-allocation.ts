import type { Prisma } from "@prisma/client";
import { applyPhysicalStockOperation, changeOrderReservation, orderStockAt, type StockLocation } from "@/lib/stock-operation";

type AllocationContext = StockLocation & { actorId: string; operationId: string };
type AllocationKind = "FIFO" | "OVERRIDE" | "DISPATCH" | "RELEASE" | "CANCEL" | "RESUME";

export function recordAllocationEvent(
  tx: Prisma.TransactionClient,
  context: { actorId: string; operationId: string },
  lineId: string,
  kind: AllocationKind,
  quantity: number,
  reason?: string,
) {
  return tx.orderAllocationEvent.create({
    data: { actorId: context.actorId, operationId: context.operationId, lineId, kind, quantity, reason },
  });
}

export const openQuantity = (line: { ordered: number; fulfilled: number; cancelled: number }) =>
  line.ordered - line.fulfilled - line.cancelled;

export async function packingClaims(tx: Prisma.TransactionClient, lineIds: string[]) {
  const claims = await tx.warehousePackageItem.groupBy({
    by: ["lineId"], where: { lineId: { in: lineIds }, package: { status: "PACKED" } }, _sum: { quantity: true },
  });
  return new Map(claims.map((item) => [item.lineId, item._sum.quantity ?? 0]));
}

export async function cancelOrderQuantity(
  tx: Prisma.TransactionClient, context: AllocationContext,
  line: { id: string; ordered: number; fulfilled: number; cancelled: number; allocated: number },
  quantity: number, claimed: number,
) {
  const open = openQuantity(line);
  if (quantity > open || quantity <= 0) throw new Error("Cancellation exceeds the unfulfilled quantity");
  const release = Math.max(0, quantity - (open - line.allocated));
  if (release > line.allocated - claimed) throw new Error("Some allocated units are packed. Ship, unpack, or cancel the package in Packing & shipments");
  if (release) await changeOrderReservation(tx, context, -release);
  await tx.fulfillmentOrderLine.update({ where: { id: line.id }, data: {
    allocated: { decrement: release }, cancelled: { increment: quantity },
  } });
  await recordAllocationEvent(tx, context, line.id, "CANCEL", quantity);
  if (release) {
    await recordAllocationEvent(tx, context, line.id, "RELEASE", release, "Cancelled allocated units");
    await allocateBackordersFifo(tx, context);
  }
}

// Both dispatch paths hold the business stock lock and validate their available allocation.
export async function requireOpenChannelFulfillment(tx: Prisma.TransactionClient, businessId: string, orderId: string) {
  const link = await tx.channelOrder.findUnique({ where: { orderId_businessId: { orderId, businessId } }, select: { state: true } });
  if (link && link.state !== "OPEN") throw new Error("A channel cancellation blocks this dispatch. Unpack any unshipped package and retry the cancellation");
}

export async function dispatchOrderLine(
  tx: Prisma.TransactionClient, context: AllocationContext,
  line: { id: string; orderId: string; allocated: number }, quantity: number, reference: string, stockOperationId: string,
) {
  await requireOpenChannelFulfillment(tx, context.businessId, line.orderId);
  if (quantity > line.allocated) throw new Error("Dispatch exceeds the units allocated to this order");
  await changeOrderReservation(tx, context, -quantity);
  const stock = await applyPhysicalStockOperation(tx, { ...context, operationId: stockOperationId, quantityDelta: -quantity, reference });
  if (!stock.applied) throw new Error("Dispatch history needs reconciliation");
  await tx.fulfillmentOrderLine.update({ where: { id: line.id }, data: {
    allocated: { decrement: quantity }, fulfilled: { increment: quantity },
  } });
  await recordAllocationEvent(tx, context, line.id, "DISPATCH", quantity);
}

export async function previewAllocation(tx: Prisma.TransactionClient, location: StockLocation, incoming = 0) {
  const stock = await orderStockAt(tx, location);
  let unallocated = (stock?.availableQty ?? 0) + incoming;
  const queue = await tx.$queryRaw<{ id: string; orderNumber: number; demand: number }[]>`
    SELECT l.id, o.number AS "orderNumber", (l.ordered - l.fulfilled - l.cancelled - l.allocated) AS demand
    FROM fulfillment_order_lines l
    JOIN fulfillment_orders o ON o.id = l."orderId" AND o."businessId" = l."businessId"
    WHERE l."businessId" = ${location.businessId} AND l."productId" = ${location.productId}
      AND o."warehouseId" = ${location.warehouseId} AND NOT l."onHold"
      AND NOT EXISTS (
        SELECT 1 FROM channel_orders c WHERE c."orderId" = o.id AND c."businessId" = o."businessId" AND c.state <> 'OPEN'
      )
      AND l.ordered > l.fulfilled + l.cancelled + l.allocated
    ORDER BY o.number, l.id
  `;
  const allocations: { lineId: string; orderNumber: number; quantity: number }[] = [];
  for (const line of queue) {
    if (unallocated === 0) break;
    const quantity = Math.min(unallocated, line.demand);
    allocations.push({ lineId: line.id, orderNumber: line.orderNumber, quantity });
    unallocated -= quantity;
  }
  return { onHand: stock?.quantity ?? 0, available: stock?.availableQty ?? 0, incoming, allocations, availableAfter: unallocated };
}

// Confirmation number is assigned inside the business lock, so it reflects commit order.
export async function allocateBackordersFifo(tx: Prisma.TransactionClient, context: AllocationContext) {
  const plan = await previewAllocation(tx, context);
  const reserved = plan.allocations.reduce((sum, item) => sum + item.quantity, 0);
  if (reserved === 0) return 0;
  await changeOrderReservation(tx, context, reserved);
  for (const item of plan.allocations) {
    await tx.fulfillmentOrderLine.update({ where: { id: item.lineId }, data: { allocated: { increment: item.quantity } } });
    await recordAllocationEvent(tx, context, item.lineId, "FIFO", item.quantity);
  }
  return reserved;
}
