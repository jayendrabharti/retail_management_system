"use server";

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { z } from "zod";
import prisma from "@/prisma/client";
import { currentWarehouseActor } from "@/lib/current-warehouse-access";
import { warehouseScope, type WarehouseActor, type WarehousePermission } from "@/lib/warehouse-access";
import { recordWarehouseOperation } from "@/lib/warehouse-workflow-write";
import { createCommercialOrder } from "@/lib/commercial-order";
import { postCommercialLedger, pricedQuantity, reconcileCommercialSale, reconcileSupplierPayable } from "@/lib/commercial-money";
import { saveInitialTags } from "@/lib/reporting-tag-store";
import { tagSelection } from "@/lib/reporting-tags";
import { activeFinanceFormula, discountForLine } from "@/lib/formulas/domain";

const id = z.string().trim().min(1).max(160);
const units = z.number().int().positive("Enter a positive whole quantity").max(1_000_000);
const money = z.string().trim().regex(/^\d{1,8}(\.\d{1,2})?$/, "Enter a price with at most two decimal places");
const rate = money.refine((value) => Number(value) <= 100, "Enter a percentage from 0 to 100");
const reference = z.string().trim().min(1, "Enter a supplier update reference").max(80);
const operation = z.object({ warehouseId: id, operationId: z.string().uuid() });
const saleInput = operation.extend({
  customerId: id, addressId: id.optional(), tagValueIds: tagSelection.optional(), dueDate: z.string().date().optional(),
  lines: z.array(z.object({
    productId: id, quantity: units, mode: z.enum(["WAREHOUSE", "DROPSHIP"]),
    unitPrice: money.optional(), discount: rate.optional(), taxRate: rate.optional(),
  })).min(1, "Add a sale line").max(30).refine((lines) =>
    new Set(lines.map((line) => line.productId + ":" + line.mode)).size === lines.length,
  "Use each product once per fulfillment mode"),
});
const purchaseInput = operation.extend({ lineId: id, supplierId: id, quantity: units, unitCost: money, taxRate: rate.optional(), discount: rate.optional(), tagValueIds: tagSelection.optional() });
const update = z.object({ warehouseId: id, lineId: id, quantity: units, reference });
const reason = z.string().trim().min(3, "Enter a short reason").max(300);
const supplierInput = z.discriminatedUnion("change", [
  update.extend({ change: z.literal("confirm") }),
  update.extend({ change: z.literal("dispatch"), tracking: reference, carrier: reference }),
  update.extend({ change: z.literal("deliver"), shipmentId: id }),
  update.extend({ change: z.literal("short"), shipmentId: id.optional(), reason }),
  update.extend({ change: z.literal("cancel"), reason }),
]);
const cancelInput = operation.extend({ lineId: id, quantity: units, reason });
const paymentInput = operation.extend({ documentId: id, document: z.enum(["sale", "purchase"]), amount: money });
type Tx = Prisma.TransactionClient;
type Operation = { warehouseId: string; operationId: string; lineId?: string; quantity?: number };

function safeMessage(error: unknown) {
  if (error instanceof z.ZodError) return error.issues[0].message;
  if (error instanceof Error && !("code" in error) && !error.name.startsWith("PrismaClient")) return error.message;
  console.error(error);
  return "The request could not be completed. Retry with the same values.";
}

function requireAdmin(actor: WarehouseActor) {
  if (!actor.isAdmin) throw new Error("A business administrator is required for customer details and billing");
}

function normalizeSupplierUpdate(input: z.infer<typeof supplierInput>) {
  const data = { ...input, reference: input.reference.toUpperCase() };
  if (data.change === "dispatch") data.tracking = data.tracking.toUpperCase();
  return data;
}

async function write<T extends Operation>(
  schema: z.ZodType<T>, input: unknown, kind: string, permission: WarehousePermission,
  work: (tx: Tx, actor: WarehouseActor, data: T) => Promise<string>, admin = false,
) {
  try {
    return await recordWarehouseOperation(schema.parse(input), kind, permission, work, admin ? requireAdmin : undefined);
  } catch (error) { return { id: null, applied: false, error: safeMessage(error) }; }
}

export async function createMixedSaleAction(input: z.infer<typeof saleInput>) {
  return write(saleInput, input, "mixed-sale", "canPack", async (tx, actor, data) => {
    const customer = await tx.party.findFirst({
      where: { id: data.customerId, businessId: actor.businessId, isActive: true, type: { in: ["CUSTOMER", "BOTH"] } },
      select: { id: true, name: true },
    });
    if (!customer) throw new Error("Customer not found in this business");
    const address = data.addressId ? await tx.address.findFirst({
      where: { id: data.addressId, partyId: customer.id, businessId: null, staffId: null, addressType: "SHIPPING", isDeleted: false },
    }) : null;
    if ((data.addressId || data.lines.some((line) => line.mode === "DROPSHIP")) && !address) {
      throw new Error("Select a saved shipping address for this customer");
    }
    const shipTo = address ? [customer.name, address.line1, address.line2, address.city, address.state,
      address.zipCode, address.country].filter(Boolean).join(", ") : null;
    const products = await tx.product.findMany({
      where: { businessId: actor.businessId, isActive: true, id: { in: data.lines.map((line) => line.productId) } },
    });
    // Invoice numbers are globally unique, while operation IDs are scoped to one business.
    const invoiceNumber = "MX-" + createHash("sha256")
      .update(JSON.stringify([actor.businessId, data.operationId])).digest("hex");
    const policy = await activeFinanceFormula(tx, actor.businessId, data.warehouseId, "DISCOUNT");
    const priced = data.lines.map((line) => {
      const product = products.find((item) => item.id === line.productId);
      if (!product || (line.mode === "WAREHOUSE" && !product.trackInventory)) throw new Error("An eligible product was not found in this business");
      const base = { ...line, unitPrice: line.unitPrice ?? product.sellingPrice, taxRate: line.taxRate ?? product.taxRate,
        discount: line.discount ?? product.discountRate };
      const calculation = discountForLine(policy, customer.id, { ...base, suppliedDiscount: line.discount });
      return { line: { ...base, formulaDiscountAmount: calculation?.amount }, calculation };
    });
    const dueDate = data.dueDate ? new Date(data.dueDate + "T00:00:00Z") : undefined;
    const { sale, items } = await createCommercialOrder(tx, { ...actor, ...data }, {
      customerId: customer.id, shipTo, invoiceNumber, lines: priced.map(({ line }) => line), dueDate,
    });
    const applications = priced.flatMap(({ calculation, line }, index) => calculation ? [{
      businessId: actor.businessId, saleId: sale.id, saleItemId: items[index].id, formulaVersionId: calculation.versionId,
      purpose: "DISCOUNT" as const, actorId: actor.actorId, source: "BILLING",
      amount: calculation.amount, inputs: { ...calculation.inputs, productId: line.productId, customerId: customer.id },
      createdAt: new Date(),
    }] : []);
    if (applications.length) await tx.financeFormulaApplication.createMany({ data: applications });
    await saveInitialTags(tx, actor, "SALE", sale.id, data.tagValueIds, data.operationId);
    await reconcileCommercialSale(tx, sale.id, data.operationId);
    return sale.id;
  }, true);
}

export async function createDropshipPurchaseAction(input: z.infer<typeof purchaseInput>) {
  return write(purchaseInput, input, "open-dropship-po", "canReceive", async (tx, actor, data) => {
    const line = await tx.saleItem.findFirst({
      where: { id: data.lineId, fulfillmentMode: "DROPSHIP", sale: { businessId: actor.businessId, warehouseId: data.warehouseId } },
      include: { dropshipLines: { select: { ordered: true, released: true } }, product: { select: { taxRate: true } } },
    });
    if (!line) throw new Error("Dropship sale line not found or access denied");
    const remaining = line.quantity - line.cancelledQuantity - line.dropshipLines.reduce((sum, row) => sum + row.ordered - row.released, 0);
    if (data.quantity > remaining) throw new Error("Purchase quantity exceeds the unassigned demand");
    const supplier = await tx.party.findFirst({
      where: { id: data.supplierId, businessId: actor.businessId, isActive: true, type: { in: ["SUPPLIER", "BOTH"] } },
      select: { id: true },
    });
    if (!supplier) throw new Error("Supplier not found in this business");
    const purchase = await tx.purchase.create({ data: {
      businessId: actor.businessId, warehouseId: data.warehouseId, partyId: supplier.id, paymentMethod: "CREDIT", status: "ORDERED",
    } });
    await saveInitialTags(tx, actor, "PURCHASE", purchase.id, data.tagValueIds, data.operationId);
    const price = { unitPrice: new Decimal(data.unitCost), taxRate: new Decimal(data.taxRate ?? line.product.taxRate), discount: new Decimal(data.discount ?? 0) };
    const quoted = pricedQuantity(price, data.quantity);
    const item = await tx.purchaseItem.create({ data: {
      ...price, purchaseId: purchase.id, productId: line.productId, quantity: data.quantity,
      totalPrice: quoted.subtotal, taxAmount: quoted.taxAmount,
    } });
    await tx.dropshipPurchaseLine.create({ data: {
      businessId: actor.businessId, saleId: line.saleId, saleItemId: line.id,
      purchaseId: purchase.id, purchaseItemId: item.id, ordered: data.quantity,
    } });
    return purchase.id;
  });
}

export async function recordSupplierUpdateAction(input: z.infer<typeof supplierInput>) {
  try {
    const data = normalizeSupplierUpdate(supplierInput.parse(input));
    const operationId = "supplier:" + createHash("sha256")
      .update(JSON.stringify([data.lineId, data.reference])).digest("hex");
    const request = { ...data, operationId };
    return await recordWarehouseOperation(request, "supplier-update", "canReceive", async (tx, actor, change) => {
      const line = await tx.dropshipPurchaseLine.findFirst({ where: {
        id: change.lineId, businessId: actor.businessId,
        purchase: { warehouseId: change.warehouseId }, sale: { warehouseId: change.warehouseId },
        saleItem: { fulfillmentMode: "DROPSHIP" },
      } });
      if (!line) throw new Error("Supplier purchase line not found or access denied");
      const qty = change.quantity;
      const available = line.ordered - line.released;
      if (change.change === "confirm") {
        if (qty > available - line.confirmed) throw new Error("Confirmation exceeds the supplier quantity still open");
        await tx.dropshipPurchaseLine.update({ where: { id: line.id }, data: { confirmed: { increment: qty } } });
      } else if (change.change === "dispatch") {
        if (qty > line.confirmed - line.dispatched) throw new Error("Dispatch exceeds confirmed units still awaiting shipment");
        const tracking = change.tracking;
        if (await tx.supplierShipment.findUnique({ where: { dropshipLineId_tracking: { dropshipLineId: line.id, tracking } } })) {
          throw new Error("This tracking number was already recorded on the line");
        }
        await tx.supplierShipment.create({ data: { dropshipLineId: line.id, tracking, carrier: change.carrier, quantity: qty } });
        await tx.dropshipPurchaseLine.update({ where: { id: line.id }, data: { dispatched: { increment: qty } } });
        await reconcileSupplierPayable(tx, line.purchaseId, operationId);
      } else if (change.change === "deliver" || (change.change === "short" && change.shipmentId)) {
        const shipment = await tx.supplierShipment.findFirst({ where: { id: change.shipmentId, dropshipLineId: line.id } });
        if (!shipment) throw new Error("Shipment not found on this supplier line");
        if (qty > shipment.quantity - shipment.delivered - shipment.shortQuantity) throw new Error("Quantity exceeds the undelivered shipment units");
        if (change.change === "deliver") {
          await tx.supplierShipment.update({ where: { id: shipment.id }, data: { delivered: { increment: qty } } });
          await tx.dropshipPurchaseLine.update({ where: { id: line.id }, data: { delivered: { increment: qty } } });
        } else {
          await tx.supplierShipment.update({ where: { id: shipment.id }, data: { shortQuantity: { increment: qty } } });
          await tx.dropshipPurchaseLine.update({ where: { id: line.id }, data: {
            released: { increment: qty }, confirmed: { decrement: qty }, dispatched: { decrement: qty },
          } });
          await reconcileSupplierPayable(tx, line.purchaseId, operationId);
        }
      } else {
        if (qty > available - line.dispatched) throw new Error("Only units that have not dispatched can be released here");
        await tx.dropshipPurchaseLine.update({ where: { id: line.id }, data: {
          released: { increment: qty }, confirmed: Math.min(line.confirmed, available - qty),
        } });
        await reconcileSupplierPayable(tx, line.purchaseId, operationId);
      }
      return line.id;
    }, undefined, (previous) => {
      // Older requests kept the entered casing in the event payload.
      const previousUpdate = supplierInput.parse(JSON.parse(previous));
      return JSON.stringify(normalizeSupplierUpdate(previousUpdate)) === JSON.stringify(data);
    });
  } catch (error) { return { id: null, applied: false, error: safeMessage(error) }; }
}

export async function cancelDropshipDemandAction(input: z.infer<typeof cancelInput>) {
  return write(cancelInput, input, "cancel-dropship-demand", "canPack", async (tx, actor, data) => {
    const sale = await tx.saleItem.findFirst({
      where: { id: data.lineId, fulfillmentMode: "DROPSHIP", sale: { warehouseId: data.warehouseId, businessId: actor.businessId } },
      include: { dropshipLines: { select: { ordered: true, released: true } } },
    });
    if (!sale) throw new Error("Dropship sale line not found or access denied");
    const remaining = sale.quantity - sale.cancelledQuantity - sale.dropshipLines.reduce((sum, row) => sum + row.ordered - row.released, 0);
    if (data.quantity > remaining) throw new Error("Release the supplier commitment first. Shipped units cannot be cancelled.");
    await tx.saleItem.update({ where: { id: sale.id }, data: { cancelledQuantity: { increment: data.quantity } } });
    await reconcileCommercialSale(tx, sale.saleId, data.operationId);
    return sale.saleId;
  }, true);
}

export async function recordCommercialPaymentAction(input: z.infer<typeof paymentInput>) {
  return write(paymentInput, input, "mixed-payment", "canView", async (tx, actor, data) => {
    const amount = new Decimal(data.amount);
    if (amount.lte(0)) throw new Error("Enter a positive payment amount");
    const where = { id: data.documentId, businessId: actor.businessId, warehouseId: data.warehouseId };
    const select = { id: true, partyId: true, balanceAmount: true, status: true } as const;
    const row = data.document === "sale" ? await tx.sale.findFirst({ where, select }) : await tx.purchase.findFirst({ where, select });
    if (!row || row.status === "CANCELLED") throw new Error("An active document was not found in this warehouse");
    if (amount.gt(row.balanceAmount)) throw new Error("Payment exceeds the outstanding balance");
    const balances = { paidAmount: { increment: amount }, balanceAmount: { decrement: amount } };
    if (data.document === "sale") {
      await tx.sale.update({ where: { id: row.id }, data: balances });
      await postCommercialLedger(tx, { businessId: actor.businessId, saleId: row.id, partyId: row.partyId },
        amount, "cash", "receivable", "RECEIPT", data.operationId, "Customer cash receipt");
    } else {
      await tx.purchase.update({ where: { id: row.id }, data: balances });
      await postCommercialLedger(tx, { businessId: actor.businessId, purchaseId: row.id, partyId: row.partyId },
        amount, "payable", "cash", "PAYMENT", data.operationId, "Supplier cash payment");
    }
    return row.id;
  }, true);
}

export async function getMixedCommercialViewAction(selected?: string) {
  try {
    const warehouseId = id.optional().parse(selected);
    const actor = await currentWarehouseActor();
    const scope = warehouseScope(actor);
    const warehouses = await prisma.warehouse.findMany({
      where: scope, orderBy: { code: "asc" }, select: {
        id: true, code: true, name: true,
        grants: { where: { memberId: actor.memberId ?? "" }, select: { canPack: true, canReceive: true } },
      },
    });
    const warehouse = warehouses.find((item) => item.id === warehouseId);
    if (warehouseId && !warehouse) throw new Error("Warehouse not found or access denied");
    const canReceive = !!warehouse && (actor.isAdmin || !!warehouse.grants[0]?.canReceive);
    const canCreate = !!warehouse && actor.isAdmin;
    const businessId = actor.businessId;
    const where = { businessId, warehouseId, warehouse: scope };
    const [sales, products, customers, suppliers, events] = warehouse ? await Promise.all([
      prisma.sale.findMany({ where, orderBy: { saleNumber: "desc" }, select: {
        id: true, saleNumber: true, status: true, totalAmount: true, paidAmount: true, balanceAmount: true,
        shipTo: actor.isAdmin, dueDate: actor.isAdmin, collectionReviewRequestedAt: actor.isAdmin,
        party: actor.isAdmin ? { select: { name: true } } : false,
        items: { orderBy: { id: "asc" }, select: {
          id: true, fulfillmentMode: true, quantity: true, cancelledQuantity: true, unitPrice: true,
          product: { select: { name: true, sku: true, costPrice: true } },
          fulfillmentLine: { select: { allocated: true, fulfilled: true, cancelled: true, order: { select: { number: true } } } },
          dropshipLines: { where: { businessId, purchase: { warehouseId, warehouse: scope } }, include: {
            purchase: { select: {
              id: true, purchaseNumber: true, totalAmount: true, paidAmount: true, balanceAmount: true,
              party: { select: { name: true } },
            } },
            purchaseItem: { select: { id: true, unitPrice: true, taxRate: true, discount: true } },
            shipments: { orderBy: [{ dispatchedAt: "asc" }, { id: "asc" }] },
          } },
        } },
      } }),
      canCreate ? prisma.product.findMany({ where: { businessId, isActive: true }, orderBy: { name: "asc" },
        select: { id: true, name: true, sku: true, trackInventory: true, sellingPrice: true } }) : [],
      actor.isAdmin ? prisma.party.findMany({ where: { businessId, type: { in: ["CUSTOMER", "BOTH"] }, isActive: true },
        orderBy: { name: "asc" }, select: { id: true, name: true, addresses: {
          where: { addressType: "SHIPPING", isDeleted: false, businessId: null, staffId: null }, select: { id: true, line1: true, city: true, zipCode: true },
        } } }) : [],
      canReceive ? prisma.party.findMany({ where: { businessId, type: { in: ["SUPPLIER", "BOTH"] }, isActive: true },
        orderBy: { name: "asc" }, select: { id: true, name: true } }) : [],
      prisma.warehouseWorkflowOperation.findMany({
        where: { ...where, kind: "supplier-update" }, orderBy: { createdAt: "desc" },
        select: { operationId: true, entityId: true, createdAt: true, payload: true },
      }),
    ]) : [[], [], [], [], []];
    return { data: {
      warehouses, warehouseId: warehouse?.id, canReceive, canCreate, isAdmin: actor.isAdmin,
      products: products.map((item) => ({ ...item, sellingPrice: item.sellingPrice.toFixed(2) })),
      customers, suppliers,
      events: events.map(({ payload, ...event }) => {
        const update = supplierInput.parse(JSON.parse(payload));
        return { ...event, change: update.change, reference: update.reference, quantity: update.quantity,
          reason: "reason" in update ? update.reason : null };
      }),
      sales: sales.map(({ items, totalAmount, balanceAmount, paidAmount, ...sale }) => ({
        ...sale, total: actor.isAdmin ? totalAmount.toFixed(2) : null,
        balance: actor.isAdmin ? balanceAmount.toFixed(2) : null, paid: actor.isAdmin ? paidAmount.toFixed(2) : null,
        items: items.map(({ product, dropshipLines, unitPrice, ...item }) => ({
          ...item, product: { name: product.name, sku: product.sku },
          unitPrice: actor.isAdmin ? unitPrice.toFixed(2) : null,
          suggestedCost: canReceive ? product.costPrice.toFixed(2) : null,
          dropshipLines: dropshipLines.map(({ purchase, purchaseItem, ...link }) => ({
            ...link, purchaseItemId: purchaseItem.id, purchaseId: purchase.id,
            purchaseNumber: purchase.purchaseNumber, supplier: purchase.party?.name,
            unitCost: canReceive ? purchaseItem.unitPrice.toFixed(2) : null,
            quotedTotal: canReceive ? pricedQuantity(purchaseItem, link.ordered).totalAmount.toFixed(2) : null,
            billed: canReceive ? purchase.totalAmount.toFixed(2) : null,
            paid: canReceive ? purchase.paidAmount.toFixed(2) : null,
            payable: canReceive ? purchase.balanceAmount.toFixed(2) : null,
          })),
        })),
      })),
    }, error: null };
  } catch (error) { return { data: null, error: safeMessage(error) }; }
}
