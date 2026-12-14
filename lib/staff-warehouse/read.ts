import "server-only";
import type { Prisma } from "@prisma/client";
import { packingClaims } from "@/lib/order-allocation";
import { resolveWarehouseActor, warehouseScope } from "@/lib/warehouse-access";
import { stationPageSize, type StationContent, type StationQuery, type StationState } from "@/lib/staff-warehouse/contracts";
import { stationContext } from "@/lib/staff-warehouse/identity";

type Tx = Prisma.TransactionClient;
const product = { select: { name: true, sku: true, barcode: true } } as const;
const date = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const pageSize = stationPageSize;
type Location = { businessId: string; warehouseId: string; warehouse: Prisma.WarehouseWhereInput };

export class StationReadError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function inventory(tx: Tx, where: Location, input: Extract<StationQuery, {tab: "inventory"}>): Promise<StationContent> {
  const exact = input.code;
  const search = input.q;
  const rows = await tx.inventory.findMany({
    where: { ...where, product: { businessId: where.businessId, isActive: true,
      ...(exact ? { OR: [{ barcode: exact }, { sku: exact }] } : search ? { OR: [
        { name: { startsWith: search, mode: "insensitive" } }, { sku: { startsWith: search, mode: "insensitive" } },
        { barcode: { startsWith: search } },
      ] } : {}),
    } }, orderBy: [{ product: { name: "asc" } }, { id: "asc" }],
    take: pageSize + 1, skip: (input.page - 1) * pageSize,
    select: { id: true, product, quantity: true, reservedQty: true, availableQty: true },
  });
  return { tab: "inventory", rows: rows.slice(0, pageSize), more: rows.length > pageSize };
}

async function orders(tx: Tx, where: Location, input: Extract<StationQuery, {tab: "orders"}>): Promise<StationContent> {
  if (!input.order) {
    const rows = await tx.fulfillmentOrder.findMany({ where: { ...where, ...(input.number ? { number: input.number } : {}) },
      select: { id: true, number: true, promisedOn: true }, orderBy: { number: "desc" }, take: pageSize + 1, skip: (input.page - 1) * pageSize });
    return { tab: "orders", rows: rows.slice(0, pageSize).map((row) => ({ ...row, promisedOn: date(row.promisedOn) })),
      more: rows.length > pageSize, order: null };
  }
  const row = await tx.fulfillmentOrder.findFirst({ where: { ...where, id: input.order }, select: {
    id: true, number: true, promisedOn: true,
    lines: { orderBy: { id: "asc" }, select: { id: true, product, ordered: true, cancelled: true, fulfilled: true, allocated: true } },
    packages: { orderBy: { number: "desc" }, take: pageSize, select: { id: true, number: true, status: true } },
  } });
  if (!row) throw new StationReadError(404, "Order was not found in this warehouse.");
  const claims = await packingClaims(tx, row.lines.map(({ id }) => id));
  return { tab: "orders", rows: [], more: false, order: { ...row, promisedOn: date(row.promisedOn),
    lines: row.lines.map((line) => ({ ...line, claimed: claims.get(line.id) ?? 0 })) } };
}

async function shipments(tx: Tx, { warehouse, ...where }: Location, input: Extract<StationQuery, {tab: "shipments"}>): Promise<StationContent> {
  const parcelWhere = { ...where, order: { warehouse } };
  if (!input.package) {
    const rows = await tx.warehousePackage.findMany({ where: { ...parcelWhere,
      ...(input.tracking ? { shipment: { tracking: input.tracking } } : {}) },
      select: { id: true, number: true, status: true, shipment: { select: { tracking: true } }, order: { select: { number: true } } },
      orderBy: { number: "desc" }, take: pageSize + 1, skip: (input.page - 1) * pageSize,
    });
    return { tab: "shipments", rows: rows.slice(0, pageSize).map(({ shipment, order, ...row }) =>
      ({ ...row, tracking: shipment?.tracking ?? null, orderNumber: order.number })),
      more: rows.length > pageSize, parcel: null };
  }
  const parcel = await tx.warehousePackage.findFirst({ where: { ...parcelWhere, id: input.package }, select: {
    id: true, number: true, status: true, order: { select: { id: true, number: true } },
    shipment: { select: { tracking: true, carrier: true, shippedOn: true, lastDeliveryOn: true } },
    items: { orderBy: { lineId: "asc" }, select: { lineId: true, quantity: true, delivered: true, line: { select: { product } } } },
  } });
  if (!parcel) throw new StationReadError(404, "Package was not found in this warehouse.");
  const { items, shipment, ...row } = parcel;
  return { tab: "shipments", rows: [], more: false, parcel: { ...row,
    shipment: shipment && { ...shipment, shippedOn: shipment.shippedOn.toISOString().slice(0, 10), lastDeliveryOn: date(shipment.lastDeliveryOn) },
    items: items.map(({ line, ...item }) => ({ ...item, product: line.product })),
  } };
}

export async function readStation(tx: Tx, identity: { userId?: string; businessId?: string }, input: StationQuery): Promise<StationState> {
  if (!identity.userId) throw new StationReadError(401, "Sign in to use Warehouse mobile.");
  const active = { userId: identity.userId, isActive: true };
  const businesses = await tx.business.findMany({ where: { isActive: true, OR: [
    { owner: active }, { users: { some: { isActive: true, user: active } } },
  ] }, select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }] });
  const selected = businesses.find(({ id }) => id === identity.businessId);
  if (!selected) {
    if (input.context || input.warehouse) throw new StationReadError(403, "This business or warehouse is no longer available.");
    return { context: null, businessId: null, businesses, warehouses: [], warehouse: null, asOf: new Date().toISOString(), content: null };
  }
  const actor = await resolveWarehouseActor(tx, identity.userId, selected.id);
  const context = stationContext(actor);
  if (input.context && context !== input.context) throw new StationReadError(409, "Your business or account changed.");
  const scope = warehouseScope(actor);
  const warehouses = (await tx.warehouse.findMany({ where: scope, orderBy: [{ code: "asc" }, { id: "asc" }],
    select: { id: true, name: true, code: true, grants: { where: { memberId: actor.memberId ?? "" }, select: { canPack: true } } },
  })).map(({ grants, ...row }) => ({ ...row, canPack: actor.isAdmin || grants.some((grant) => grant.canPack) }));
  const warehouse = warehouses.find(({ id }) => id === input.warehouse);
  if (input.warehouse && !warehouse) throw new StationReadError(403, "Warehouse access is unavailable.");
  const state = { context, businessId: actor.businessId, businesses, warehouses, warehouse: warehouse?.id ?? null, asOf: new Date().toISOString() };
  if (!warehouse) return { ...state, content: null };
  const where = { businessId: actor.businessId, warehouseId: warehouse.id, warehouse: scope };
  const content = input.tab === "inventory" ? await inventory(tx, where, input)
    : input.tab === "orders" ? await orders(tx, where, input) : await shipments(tx, where, input);
  return { ...state, content };
}

