import type { Prisma, Sale, SaleLineMode } from "@prisma/client";
import { appendIntegrationEvent } from "@/lib/integration-events";
import { allocateBackordersFifo } from "@/lib/order-allocation";

type Tx = Prisma.TransactionClient;
type Scope = { businessId: string; warehouseId: string; actorId: string; operationId: string };
type Line = { productId: string; quantity: number; mode: SaleLineMode; unitPrice: Prisma.Decimal | string; taxRate: Prisma.Decimal | string;
  discount: Prisma.Decimal | string; sourceAmounts?: Prisma.InputJsonObject; formulaDiscountAmount?: string };

export async function requireActivePaymentTerm(db: Pick<Tx, "paymentTerm">, businessId: string, id: string) {
  const term = await db.paymentTerm.findUnique({
    where: { id, businessId, isActive: true },
    select: { id: true },
  });
  if (!term) throw new Error("Payment term not found");
}

export async function assignLegacyInvoiceNumber(tx: Tx, sale: Pick<Sale, "id" | "businessId" | "saleNumber">) {
  // The database allocates saleNumber across businesses. Older invoices used per-business counts.
  const candidate = `INV-${String(sale.saleNumber).padStart(6, "0")}`;
  const taken = await tx.sale.findUnique({ where: { invoiceNumber: candidate }, select: { id: true } });
  return tx.sale.update({
    where: { id: sale.id, businessId: sale.businessId, warehouseId: null },
    data: { invoiceNumber: taken ? `${candidate}-${sale.id}` : candidate },
  });
}

export async function appendCommercialLine(
  tx: Tx, scope: Scope, saleId: string, orderId: string | undefined, line: Line,
) {
  const fulfillmentLine = line.mode === "WAREHOUSE" && orderId ? await tx.fulfillmentOrderLine.create({
    data: { businessId: scope.businessId, orderId, productId: line.productId, ordered: line.quantity },
  }) : null;
  const item = await tx.saleItem.create({
    data: {
      saleId, productId: line.productId, quantity: line.quantity, fulfillmentMode: line.mode,
      fulfillmentLineId: fulfillmentLine?.id, unitPrice: line.unitPrice, taxRate: line.taxRate,
      discount: line.discount, totalPrice: 0, sourceAmounts: line.sourceAmounts, formulaDiscountAmount: line.formulaDiscountAmount,
    },
  });
  if (fulfillmentLine) await allocateBackordersFifo(tx, { ...scope, productId: line.productId });
  return item;
}

export async function createCommercialOrder(tx: Tx, scope: Scope, data: {
  customerId: string; shipTo: string | null; invoiceNumber: string; lines: Line[];
  saleDate?: Date; dueDate?: Date; shippingAmount?: string;
}) {
  const sale = await tx.sale.create({ data: {
    businessId: scope.businessId, warehouseId: scope.warehouseId, partyId: data.customerId,
    shipTo: data.shipTo, invoiceNumber: data.invoiceNumber, saleDate: data.saleDate, dueDate: data.dueDate, shippingAmount: data.shippingAmount,
    paymentMethod: "CREDIT", status: "CONFIRMED",
  } });
  const order = data.lines.some((line) => line.mode === "WAREHOUSE") ? await tx.fulfillmentOrder.create({
    data: { businessId: scope.businessId, warehouseId: scope.warehouseId, customerId: data.customerId },
  }) : null;
  const items = [];
  for (const line of data.lines) items.push(await appendCommercialLine(tx, scope, sale.id, order?.id, line));
  if (order) {
    const { businessId, warehouseId, operationId } = scope;
    await appendIntegrationEvent(tx, { businessId, warehouseId, operationId, type: "order.confirmed", entityId: order.id, orderId: order.id });
  }
  return { sale, order, items };
}
