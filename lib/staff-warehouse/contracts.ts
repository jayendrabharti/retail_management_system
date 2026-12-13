import { z } from "zod";

export const stationId = z.string().trim().min(1).max(160);
export const scopeKey = z.string().regex(/^[0-9a-f]{64}$/);
export const searchText = z.string().trim().max(100);
export const scanText = z.string().trim().min(1, "Enter a barcode or exact SKU.").max(100)
  .refine((value) => !/[\x00-\x1f\x7f]/.test(value), "Remove control characters from the code.");

const choices = z.object({ context: scopeKey.optional(), warehouse: stationId.optional() });
const page = z.coerce.number().int().min(1).max(1000).default(1);
export const stationQuery = z.discriminatedUnion("tab", [
  choices.extend({ tab: z.literal("inventory"), q: searchText.default(""), code: scanText.optional(), page }),
  choices.extend({ tab: z.literal("orders"), order: stationId.optional(), number: z.coerce.number().int().positive().max(2147483647).optional(), page }),
  choices.extend({ tab: z.literal("shipments"), package: stationId.optional(), tracking: z.string().trim().min(1).max(120).optional(), page }),
]);
export type StationQuery = z.output<typeof stationQuery>;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date.");
const count = z.number().int().positive("Enter a positive whole quantity.").max(1_000_000);
const lines = z.array(z.object({ lineId: stationId, quantity: count })).min(1, "Enter a quantity for at least one item.").max(30)
  .refine((rows) => new Set(rows.map((row) => row.lineId)).size === rows.length, "Use each order line once.")
  .transform((rows) => rows.sort((a, b) => a.lineId.localeCompare(b.lineId)));
const parcel = z.object({ packageId: stationId });
export const stationCommand = z.discriminatedUnion("change", [
  z.object({ change: z.literal("pick"), orderId: stationId, lines }),
  parcel.extend({ change: z.literal("pack") }),
  parcel.extend({ change: z.literal("ship"), shippedOn: date, carrier: z.string().trim().min(1, "Enter a carrier.").max(80),
    tracking: z.string().trim().min(1, "Enter a tracking number.").max(120) }),
  parcel.extend({ change: z.literal("deliver"), deliveredOn: date, lines }),
  parcel.extend({ change: z.literal("issue"), reason: z.string().trim().min(3, "Enter an issue description.").max(300),
    correction: z.object({ carrier: z.string().trim().min(1).max(80), tracking: z.string().trim().min(1).max(120) }).optional() }),
]);
export type StationCommand = z.output<typeof stationCommand>;
export const stationWrite = z.object({ context: scopeKey, warehouseId: stationId, operationId: z.string().uuid(), command: stationCommand });

export const stationPageSize = 24;
export type StationProduct = { name: string; sku: string; barcode: string | null };
export type StationWarehouse = { id: string; name: string; code: string; canPack: boolean };
export type StationLine = { id: string; product: StationProduct; ordered: number; cancelled: number; fulfilled: number; allocated: number; claimed: number };
export type StationPackage = { id: string; number: number; status: "DRAFT" | "PACKED" | "SHIPPED" | "DELIVERED" | "CANCELLED";
  order: { id: string; number: number }; shipment: { carrier: string; tracking: string; shippedOn: string; lastDeliveryOn: string | null } | null;
  items: { lineId: string; quantity: number; delivered: number; product: StationProduct }[] };
export type StationContent =
  | { tab: "inventory"; rows: { id: string; product: StationProduct; quantity: number; reservedQty: number; availableQty: number }[]; more: boolean }
  | { tab: "orders"; rows: { id: string; number: number; promisedOn: string | null }[]; more: boolean;
      order: { id: string; number: number; promisedOn: string | null; lines: StationLine[]; packages: { id: string; number: number; status: StationPackage["status"] }[] } | null }
  | { tab: "shipments"; rows: { id: string; number: number; status: StationPackage["status"]; tracking: string | null; orderNumber: number }[]; more: boolean;
      parcel: StationPackage | null };
export type StationState = {
  context: string | null;
  businessId: string | null;
  businesses: { id: string; name: string }[];
  warehouses: StationWarehouse[];
  warehouse: string | null;
  asOf: string;
  content: StationContent | null;
};

