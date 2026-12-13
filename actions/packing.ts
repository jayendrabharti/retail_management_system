"use server";

import { z } from "zod";
import prisma from "@/prisma/client";
import { currentWarehouseActor } from "@/lib/current-warehouse-access";
import { requireWarehouse, warehouseScope } from "@/lib/warehouse-access";
import { createWarehousePackage, updateWarehousePackage, id, tracking, updateInput, message } from "@/lib/warehouse-packages";

export async function createWarehousePackageAction(input: Parameters<typeof createWarehousePackage>[0], expectedContext?: string) {
  return createWarehousePackage(input, expectedContext);
}

export async function updateWarehousePackageAction(input: Parameters<typeof updateWarehousePackage>[0], expectedContext?: string) {
  return updateWarehousePackage(input, expectedContext);
}

export async function findPackagesByTrackingAction(input: { warehouseId: string; tracking: string }) {
  try {
    const requested = z.object({ warehouseId: id, tracking: tracking.shape.tracking }).parse(input);
    const actor = await currentWarehouseActor();
    const warehouse = await requireWarehouse(prisma, actor, requested.warehouseId);
    const packages = await prisma.warehousePackage.findMany({
      where: { businessId: actor.businessId, warehouseId: warehouse.id,
        order: { warehouse: warehouseScope(actor) }, shipment: { tracking: requested.tracking } },
      orderBy: { number: "desc" }, take: 51,
      select: { id: true, number: true, status: true, order: { select: { id: true, number: true } },
        shipment: { select: { carrier: true } } },
    });
    return { data: { packages: packages.slice(0, 50), more: packages.length > 50 }, error: null };
  } catch (error) { return { data: null, error: message(error) }; }
}

export async function getPackingViewAction(input: { warehouseId?: string; orderId?: string; packageId?: string }) {
  try {
    const requested = z.object({ warehouseId: id.optional(), orderId: id.optional(), packageId: id.optional() }).parse(input);
    const actor = await currentWarehouseActor();
    const scope = warehouseScope(actor);
    const warehouses = await prisma.warehouse.findMany({ where: scope, orderBy: { code: "asc" }, select: {
      id: true, code: true, name: true, grants: { where: { memberId: actor.memberId ?? "" }, select: { canPack: true } },
    } });
    const warehouse = warehouses.find((row) => row.id === requested.warehouseId);
    if (requested.warehouseId && !warehouse) throw new Error("Warehouse not found or access denied");
    const canPack = !!warehouse && (actor.isAdmin || !!warehouse.grants[0]?.canPack);
    const orderScope = { businessId: actor.businessId, warehouseId: warehouse?.id, warehouse: scope };
    const orders = warehouse ? await prisma.fulfillmentOrder.findMany({
      where: orderScope, select: { id: true, number: true }, orderBy: { number: "desc" },
    }) : [];
    const order = warehouse && requested.orderId ? await prisma.fulfillmentOrder.findFirst({
      where: { ...orderScope, id: requested.orderId,
        ...(requested.packageId ? { packages: { some: { id: requested.packageId } } } : {}) },
      select: {
        id: true, number: true,
        lines: { select: { id: true, allocated: true, product: { select: { name: true, sku: true } } }, orderBy: { id: "asc" } },
        packages: { orderBy: { number: "asc" }, include: {
          items: { orderBy: { lineId: "asc" } }, shipment: true,
          slips: canPack ? { select: { revision: true }, orderBy: { revision: "desc" } } : false,
        } },
      },
    }) : null;
    if (requested.packageId && !order) throw new Error("Package not found in this order or access denied");
    if (requested.orderId && !order) throw new Error("Order not found in this warehouse or access denied");
    const rawEvents = order ? await prisma.warehouseWorkflowOperation.findMany({
      where: { businessId: actor.businessId, warehouseId: warehouse?.id, warehouse: scope,
        entityId: { in: order.packages.map((parcel) => parcel.id) }, kind: { startsWith: "package-" } },
      select: { operationId: true, actorId: true, createdAt: true, kind: true, entityId: true, payload: true },
      orderBy: [{ createdAt: "desc" }, { operationId: "desc" }],
    }) : [];
    const claims = new Map<string, number>();
    for (const parcel of order?.packages ?? []) {
      if (parcel.status !== "PACKED") continue;
      for (const item of parcel.items) claims.set(item.lineId, (claims.get(item.lineId) ?? 0) + item.quantity);
    }
    const events = rawEvents.map(({ payload, ...event }) => {
      const change = updateInput.safeParse(JSON.parse(payload));
      return { ...event, change: change.success ? change.data : null };
    });
    return { data: { warehouses, orders, canPack, canManageTemplates: actor.isAdmin, order: order && { ...order,
      lines: order.lines.map((line) => ({ ...line, claimed: claims.get(line.id) ?? 0 })),
    }, events }, error: null };
  } catch (error) { return { data: null, error: message(error) }; }
}
