import type { Prisma } from "@prisma/client";
import { resolveDocumentTemplate } from "@/lib/document-data";

export const packingSlipItem = { orderBy: { lineId: "asc" }, select: { quantity: true, line: { select: {
  product: { select: { name: true, sku: true, description: true } },
  saleItem: { select: { fulfillmentMode: true, sale: { select: { businessId: true, warehouseId: true, shipTo: true } } } },
} } } } satisfies Prisma.WarehousePackage$itemsArgs;

export async function buildPackingSlipSnapshot(tx: Prisma.TransactionClient, parcel: {
  businessId: string; warehouseId: string; orderId: string; number: number;
  items: Prisma.WarehousePackageItemGetPayload<typeof packingSlipItem>[];
}) {
  const order = await tx.fulfillmentOrder.findFirstOrThrow({ where: { id: parcel.orderId, businessId: parcel.businessId, warehouseId: parcel.warehouseId },
    select: { number: true, warehouse: { select: { code: true, name: true, business: { select: { name: true } } } },
      customer: { select: { name: true } } } });
  const linkedSale = parcel.items.map(({ line }) => line.saleItem).find((entry) => entry?.fulfillmentMode === "WAREHOUSE"
    && entry.sale.businessId === parcel.businessId && entry.sale.warehouseId === parcel.warehouseId && entry.sale.shipTo);
  return {
    format: 1, packageNumber: parcel.number, orderNumber: order.number, business: order.warehouse.business.name,
    warehouse: order.warehouse.name, warehouseCode: order.warehouse.code, recipient: linkedSale?.sale.shipTo ?? order.customer?.name ?? null,
    items: parcel.items.map((item) => ({ ...item.line.product, quantity: item.quantity })),
    template: await resolveDocumentTemplate(tx, parcel.businessId, "PACKING_SLIP"),
  };
}
