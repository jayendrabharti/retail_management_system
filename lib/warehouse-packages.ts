import "server-only";
import { z } from "zod";
import { dispatchOrderLine, packingClaims, requireOpenChannelFulfillment } from "@/lib/order-allocation";
import { buildPackingSlipSnapshot } from "@/lib/packing-document-data";
import { recordWarehouseOperation, WarehouseSessionEnded, type WarehouseRequestAuthorization } from "@/lib/warehouse-workflow-write";
import { appendIntegrationEvent } from "@/lib/integration-events";
import { queueChannelShipment } from "@/lib/channels/publications";
import { requireStationContext } from "@/lib/staff-warehouse/identity";

export const id = z.string().trim().min(1).max(160);
const quantity = z.number().int().positive("Enter a positive whole quantity").max(1_000_000);
const lines = z.array(z.object({ lineId: id, quantity })).min(1, "Enter a quantity for at least one item").max(30)
  .refine((rows) => new Set(rows.map((row) => row.lineId)).size === rows.length, "Use each order line once")
  .transform((rows) => rows.sort((a, b) => a.lineId.localeCompare(b.lineId)));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date").refine((value) => {
  const day = new Date(value + "T00:00:00Z");
  return value >= "0001-01-01" && !Number.isNaN(day.valueOf()) && day.toISOString().slice(0, 10) === value;
}, "Enter a valid date");
const day = (value: string) => new Date(value + "T00:00:00Z");
const operation = z.object({ warehouseId: id, operationId: z.string().uuid() });
const createInput = operation.extend({ orderId: id, lines });
const update = operation.extend({ packageId: id });
export const tracking = z.object({ carrier: z.string().trim().min(1, "Enter a carrier").max(80),
  tracking: z.string().trim().min(1, "Enter a tracking number").max(120) });
const reason = z.string().trim().min(3, "Enter a reason").max(300);
const deliveryInput = update.extend({ change: z.literal("deliver"), deliveredOn: date, lines });
const deliveryCorrectionInput = update.extend({
  change: z.literal("correct-delivery"), deliveryOperationId: z.string().uuid(), reason,
});
export const updateInput = z.discriminatedUnion("change", [
  update.extend({ change: z.literal("quantities"), expectedRevision: z.number().int().positive(), lines }),
  update.extend({ change: z.literal("pack") }),
  update.extend({ change: z.literal("unpack") }),
  update.extend({ change: z.literal("cancel"), reason }),
  update.extend({ change: z.literal("ship"), shippedOn: date, ...tracking.shape }),
  deliveryInput,
  deliveryCorrectionInput,
  update.extend({ change: z.literal("issue"), reason, correction: tracking.optional() }),
]);

export function message(error: unknown) {
  if (error instanceof z.ZodError) return error.issues[0].message;
  if (error instanceof Error && !("code" in error) && !error.name.startsWith("PrismaClient")) return error.message;
  console.error(error);
  return "The request could not be completed. Retry using the same values.";
}

export async function createWarehousePackage(input: z.input<typeof createInput>, expectedContext?: string, authorization?: WarehouseRequestAuthorization) {
  try {
    const data = createInput.parse(input);
    return await recordWarehouseOperation(data, "package-create", "canPack", async (tx, actor, request) => {
      const order = await tx.fulfillmentOrder.findFirst({
        where: { id: request.orderId, businessId: actor.businessId, warehouseId: request.warehouseId },
        select: { lines: { where: { id: { in: request.lines.map((item) => item.lineId) } }, select: { id: true, allocated: true } } },
      });
      if (!order || order.lines.length !== request.lines.length) throw new Error("Order or order line not found in this warehouse");
      const claims = await packingClaims(tx, order.lines.map((line) => line.id));
      for (const item of request.lines) {
        const line = order.lines.find((line) => line.id === item.lineId)!;
        if (item.quantity > line.allocated - (claims.get(line.id) ?? 0)) {
          throw new Error("Package quantity exceeds the unclaimed allocation");
        }
      }
      const parcel = await tx.warehousePackage.create({ data: {
        orderId: request.orderId, warehouseId: request.warehouseId, businessId: actor.businessId,
      } });
      await tx.warehousePackageItem.createMany({ data: request.lines.map((item) => ({
        ...item, packageId: parcel.id, orderId: request.orderId,
      })) });
      return parcel.id;
    }, (actor) => requireStationContext(actor, expectedContext), undefined, authorization);
  } catch (error) {
    if (error instanceof WarehouseSessionEnded) throw error;
    return { id: null, applied: false, error: message(error) };
  }
}

export async function updateWarehousePackage(input: z.input<typeof updateInput>, expectedContext?: string, authorization?: WarehouseRequestAuthorization) {
  try {
    const data = updateInput.parse(input);
    return await recordWarehouseOperation(data, "package-" + data.change, "canPack", async (tx, actor, request) => {
      const parcel = await tx.warehousePackage.findFirst({
        where: { id: request.packageId, businessId: actor.businessId, warehouseId: request.warehouseId },
        include: { shipment: true, items: { orderBy: { lineId: "asc" }, include: { line: {
          include: { product: { select: { name: true, sku: true, description: true } }, saleItem: { select: {
            fulfillmentMode: true, sale: { select: { businessId: true, warehouseId: true, shipTo: true } },
          } } },
        } } } },
      });
      if (!parcel) throw new Error("Package not found or access denied");
      if ((request.change === "pack" || request.change === "ship") && parcel.items.some(({ line }) => {
        const link = line.saleItem;
        return link && (link.fulfillmentMode !== "WAREHOUSE" || link.sale.businessId !== actor.businessId ||
          link.sale.warehouseId !== parcel.warehouseId);
      })) throw new Error("This sale line is outside the warehouse allocation workflow");
      const packageId = parcel.id;
      const shipped = parcel.status === "SHIPPED" || parcel.status === "DELIVERED";
      const setStatus = (status: typeof parcel.status) => tx.warehousePackage.update({ where: { id: packageId }, data: { status } });
      const recordEvent = (type: "package.packed" | "package.shipped" | "package.delivered") => appendIntegrationEvent(tx, {
        businessId: actor.businessId, warehouseId: parcel.warehouseId, operationId: request.operationId,
        type, entityId: packageId, orderId: parcel.orderId,
      });
      switch (request.change) {
        case "quantities": {
          if (parcel.status !== "DRAFT") throw new Error("Only draft package quantities can be edited.");
          if (parcel.contentsRevision !== request.expectedRevision) throw new Error("Package quantities changed. Refresh before editing.");
          const quantities = new Map(request.lines.map((line) => [line.lineId, line.quantity]));
          if (parcel.items.length !== request.lines.length || parcel.items.some((item) => !quantities.has(item.lineId))) {
            throw new Error("Enter a positive quantity for every existing package item.");
          }
          const claims = await packingClaims(tx, parcel.items.map((item) => item.lineId));
          const edited = parcel.items.filter((item) => item.quantity !== quantities.get(item.lineId));
          for (const item of parcel.items) {
            if (quantities.get(item.lineId)! > item.line.allocated - (claims.get(item.lineId) ?? 0)) {
              throw new Error("Package quantity exceeds the unclaimed allocation");
            }
          }
          for (const item of edited) {
            await tx.warehousePackageItem.update({ where: { packageId_lineId: { packageId, lineId: item.lineId } },
              data: { quantity: quantities.get(item.lineId)! } });
          }
          if (edited.length) await tx.warehousePackage.update({ where: { id: packageId }, data: { contentsRevision: { increment: 1 } } });
          break;
        }
        case "pack": {
          if (parcel.status !== "DRAFT") throw new Error("Only draft packages can be packed");
          await requireOpenChannelFulfillment(tx, actor.businessId, parcel.orderId);
          const claims = await packingClaims(tx, parcel.items.map((item) => item.lineId));
          if (!parcel.items.length || parcel.items.some((item) => item.quantity > item.line.allocated - (claims.get(item.lineId) ?? 0))) {
            throw new Error("Package quantity exceeds the unclaimed allocation");
          }
          const revision = parcel.slipRevision + 1;
          const snapshot = await buildPackingSlipSnapshot(tx, parcel);
          await tx.warehousePackingSlip.create({ data: { packageId, revision, snapshot } });
          await tx.warehousePackage.update({ where: { id: packageId }, data: { status: "PACKED", slipRevision: revision } });
          await recordEvent("package.packed");
          break;
        }
        case "unpack":
        case "cancel":
          if (shipped) throw new Error("A shipped package requires a shipment issue or return. Stock was not changed");
          if (request.change === "unpack" && parcel.status !== "PACKED") throw new Error("Only packed packages can be unpacked");
          if (parcel.status === "CANCELLED") throw new Error("This package is already cancelled");
          await setStatus(request.change === "unpack" ? "DRAFT" : "CANCELLED");
          break;
        case "ship": {
          if (parcel.status !== "PACKED" || !parcel.items.length) throw new Error("Only a packed package can be shipped");
          const claims = await packingClaims(tx, parcel.items.map((item) => item.lineId));
          for (const item of parcel.items) {
            if ((claims.get(item.lineId) ?? 0) > item.line.allocated) throw new Error("Reconcile the packing claims before shipping");
            await dispatchOrderLine(tx, { ...actor, ...request, productId: item.line.productId },
              item.line, item.quantity, packageId, `package-dispatch:${packageId}:${item.lineId}`);
          }
          await tx.warehouseShipment.create({ data: {
            packageId, carrier: request.carrier, tracking: request.tracking, shippedOn: day(request.shippedOn),
          } });
          await setStatus("SHIPPED");
          await recordEvent("package.shipped");
          break;
        }
        case "deliver": {
          if (parcel.status !== "SHIPPED" || !parcel.shipment) throw new Error("Only an open shipment can receive a delivery update");
          const deliveredOn = day(request.deliveredOn);
          if (deliveredOn < parcel.shipment.shippedOn) throw new Error("Delivery cannot be before the shipping date");
          const delivered = new Map(request.lines.map((item) => [item.lineId, item.quantity]));
          for (const item of request.lines) {
            const row = parcel.items.find((row) => row.lineId === item.lineId);
            if (!row || item.quantity > row.quantity - row.delivered) throw new Error("Delivery quantity exceeds the units pending for this package item");
            await tx.warehousePackageItem.update({
              where: { packageId_lineId: { packageId, lineId: item.lineId } },
              data: { delivered: { increment: item.quantity } },
            });
          }
          if (!parcel.shipment.lastDeliveryOn || deliveredOn > parcel.shipment.lastDeliveryOn) {
            await tx.warehouseShipment.update({ where: { packageId }, data: { lastDeliveryOn: deliveredOn } });
          }
          if (parcel.items.every((row) => row.delivered + (delivered.get(row.lineId) ?? 0) === row.quantity)) {
            await setStatus("DELIVERED");
            await recordEvent("package.delivered");
          }
          break;
        }
        case "correct-delivery": {
          if (!shipped || !parcel.shipment) throw new Error("Only a shipped package can have its delivery corrected");
          const history = await tx.warehouseWorkflowOperation.findMany({
            where: { businessId: actor.businessId, warehouseId: parcel.warehouseId, entityId: packageId,
              kind: { in: ["package-deliver", "package-correct-delivery"] } },
            select: { kind: true, operationId: true, payload: true },
          });
          const corrected = new Set(history.filter((event) => event.kind === "package-correct-delivery")
            .map((event) => deliveryCorrectionInput.parse(JSON.parse(event.payload)).deliveryOperationId));
          if (corrected.has(request.deliveryOperationId)) throw new Error("This delivery was already corrected");
          const deliveries = history.filter((event) => event.kind === "package-deliver" && !corrected.has(event.operationId))
            .map((event) => ({ id: event.operationId, data: deliveryInput.parse(JSON.parse(event.payload)) }));
          const original = deliveries.find((event) => event.id === request.deliveryOperationId);
          if (!original) throw new Error("Delivery record not found for this package");
          for (const item of original.data.lines) {
            const row = parcel.items.find((row) => row.lineId === item.lineId);
            if (!row || row.delivered < item.quantity) throw new Error("Reconcile the package delivery history before correcting it");
            await tx.warehousePackageItem.update({
              where: { packageId_lineId: { packageId, lineId: item.lineId } },
              data: { delivered: { decrement: item.quantity } },
            });
          }
          const latest = deliveries.filter((event) => event.id !== original.id)
            .map((event) => event.data.deliveredOn).sort().at(-1);
          await tx.warehouseShipment.update({ where: { packageId }, data: { lastDeliveryOn: latest ? day(latest) : null } });
          await setStatus("SHIPPED");
          break;
        }
        case "issue":
          if (!shipped || !parcel.shipment) throw new Error("Shipment issues can only be recorded after dispatch");
          if (request.correction) await tx.warehouseShipment.update({ where: { packageId }, data: request.correction });
          break;
      }
      if (["ship", "deliver", "correct-delivery", "issue"].includes(request.change)) {
        await queueChannelShipment(tx, {
          businessId: actor.businessId, warehouseId: parcel.warehouseId, orderId: parcel.orderId, operationId: request.operationId,
        }, { packageId });
      }
      return packageId;
    }, (actor) => requireStationContext(actor, expectedContext), undefined, authorization);
  } catch (error) {
    if (error instanceof WarehouseSessionEnded) throw error;
    return { id: null, applied: false, error: message(error) };
  }
}

