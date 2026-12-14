import type { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { z } from "zod";
import { cents, pricedQuantity } from "@/lib/commercial-money";
import { sourceAmountsSchema } from "@/lib/channels/contracts";
import { documentKind, gallerySettings, templateSnapshot, type DocumentKind, type DocumentSnapshot, type TemplateSnapshot } from "@/lib/document-layout";
import { defaultWarehouseId, requireWarehouse, type WarehouseActor } from "@/lib/warehouse-access";

type Tx = Prisma.TransactionClient;
type Line = DocumentSnapshot["lines"][number];
export const documentId = z.string().trim().min(1).max(160);
const sourceType = z.enum(["SALE", "PURCHASE", "FULFILLMENT_ORDER", "REPLENISHMENT_ORDER", "QUOTATION", "RETURN"]);
type SourceType = z.infer<typeof sourceType>;
export const sourceInput = z.object({ kind: documentKind, warehouseId: documentId, sourceType, sourceId: documentId });
type Source = z.infer<typeof sourceInput>;
const allowedSources: Record<DocumentKind, SourceType[]> = {
  INVOICE: ["SALE"], SALES_ORDER: ["SALE", "FULFILLMENT_ORDER"], PURCHASE_ORDER: ["PURCHASE", "REPLENISHMENT_ORDER"],
  QUOTATION: ["QUOTATION"], SALES_RETURN: ["RETURN"], PACKING_SLIP: [],
};
const date = (value: Date) => value.toISOString().slice(0, 10);
const amount = (value: Decimal) => cents(value).toFixed(2);
const product = { select: { businessId: true, name: true, sku: true, description: true } } as const;
const items = { include: { product }, orderBy: { id: "asc" } } as const;
const address = { where: { addressType: "BILLING", isDeleted: false, staffId: null, businessId: null },
  orderBy: [{ isDefault: "desc" }, { id: "asc" }], take: 1 } satisfies Prisma.Party$addressesArgs;
const party = { include: { addresses: address } } as const;

function partyText(value: { businessId: string; name: string; addresses: Array<{
  line1: string; line2: string | null; city: string; state: string; zipCode: string; country: string;
}> } | null | undefined, businessId: string) {
  if (!value || value.businessId !== businessId) return undefined;
  const billing = value.addresses[0];
  return billing ? [value.name, billing.line1, billing.line2, [billing.city, billing.state, billing.zipCode].join(", "), billing.country]
    .filter(Boolean).join("\n") : value.name;
}

function lineItem(item: { product: { businessId: string; name: string; sku: string; description: string | null } },
  businessId: string, quantity: Decimal | number, price?: { unitPrice: Decimal; discount?: Decimal; taxRate?: Decimal }): Line {
  if (item.product.businessId !== businessId) throw new Error("A source item is outside this business");
  return { item: item.product.name, sku: item.product.sku, quantity: quantity.toString(),
    ...(item.product.description ? { description: item.product.description } : {}),
    ...(price ? { unitPrice: amount(price.unitPrice) } : {}),
    ...(price?.discount ? { discount: price.discount.toString() } : {}),
    ...(price?.taxRate ? { tax: price.taxRate.toString() } : {}) };
}

function totals(value: { subtotal: Decimal; discountAmount: Decimal; taxAmount: Decimal;
  shippingAmount?: Decimal; totalAmount: Decimal; paidAmount?: Decimal; balanceAmount?: Decimal }) {
  const shipping = cents(value.shippingAmount ?? new Decimal(0));
  const shown = cents(value.subtotal).minus(cents(value.discountAmount)).plus(cents(value.taxAmount)).plus(shipping);
  const rounding = cents(value.totalAmount).minus(shown);
  return [ { label: "Subtotal", amount: amount(value.subtotal) }, { label: "Discount", amount: amount(value.discountAmount) },
    { label: "Tax", amount: amount(value.taxAmount) },
    ...(!shipping.isZero() ? [{ label: "Shipping", amount: amount(shipping) }] : []),
    ...(!rounding.isZero() ? [{ label: "Rounding adjustment", amount: amount(rounding) }] : []),
    { label: "Total", amount: amount(value.totalAmount) },
    ...(value.paidAmount && value.balanceAmount ? [{ label: "Paid at issue", amount: amount(value.paidAmount) },
      { label: "Balance at issue", amount: amount(value.balanceAmount) }] : []) ];
}

export function requireDocumentAdmin(actor: WarehouseActor) {
  if (!actor.isAdmin) throw new Error("Business administration is required for document templates and commercial documents");
}

export async function resolveDocumentTemplate(tx: Tx, businessId: string, kind: DocumentKind, templateId?: string): Promise<TemplateSnapshot> {
  const row = templateId ? await tx.documentTemplate.findFirst({ where: { id: templateId, businessId, kind } })
    : (await tx.documentDefault.findUnique({ where: { businessId_kind: { businessId, kind } }, include: { template: true } }))?.template;
  if (templateId && !row) throw new Error("Template not found for this business and document type");
  return row ? templateSnapshot.parse(row) : { id: null, name: "Classic", version: 1, settings: gallerySettings(kind) };
}

export async function listDocumentSources(tx: Tx, actor: WarehouseActor, kind: DocumentKind, warehouseId: string) {
  const { businessId } = actor;
  await requireWarehouse(tx, actor, warehouseId);
  const legacy = warehouseId === defaultWarehouseId(businessId);
  const scope = { businessId, OR: [{ warehouseId }, ...(legacy ? [{ warehouseId: null }] : [])] };
  const rows = await Promise.all(allowedSources[kind].map(async (type) => {
    switch (type) {
      case "SALE": return (await tx.sale.findMany({ where: scope, select: { id: true, saleNumber: true }, orderBy: { saleNumber: "desc" }, take: 100 }))
        .map((row) => ({ id: row.id, type, label: `Sale #${row.saleNumber}` }));
      case "PURCHASE": return (await tx.purchase.findMany({ where: scope, select: { id: true, purchaseNumber: true }, orderBy: { purchaseNumber: "desc" }, take: 100 }))
        .map((row) => ({ id: row.id, type, label: `Purchase #${row.purchaseNumber}` }));
      case "FULFILLMENT_ORDER": return (await tx.fulfillmentOrder.findMany({ where: { businessId, warehouseId }, select: { id: true, number: true }, orderBy: { number: "desc" }, take: 100 }))
        .map((row) => ({ id: row.id, type, label: `Fulfillment order #${row.number}` }));
      case "REPLENISHMENT_ORDER": return (await tx.replenishmentOrder.findMany({ where: { businessId, warehouseId }, select: { id: true, number: true }, orderBy: { number: "desc" }, take: 100 }))
        .map((row) => ({ id: row.id, type, label: `Replenishment order #${row.number}` }));
      case "QUOTATION": return legacy ? (await tx.quotation.findMany({ where: { businessId }, select: { id: true, quotationNumber: true }, orderBy: { quotationNumber: "desc" }, take: 100 }))
        .map((row) => ({ id: row.id, type, label: `Quotation #${row.quotationNumber}` })) : [];
      case "RETURN": return legacy ? (await tx.return.findMany({
        where: { businessId, OR: [{ saleId: null }, { sale: { businessId, warehouseId: null } }] }, select: { id: true, returnNumber: true },
        orderBy: { returnNumber: "desc" }, take: 100,
      })).map((row) => ({ id: row.id, type, label: `Return #${row.returnNumber}` })) : [];
    }
  }));
  return rows.flat();
}

export async function readDocumentSource(tx: Tx, actor: WarehouseActor, source: Source) {
  const { businessId } = actor;
  const { warehouseId, kind, sourceId: id } = source;
  if (!allowedSources[kind].includes(source.sourceType)) throw new Error("Choose a source for this document type");
  const warehouse = await requireWarehouse(tx, actor, warehouseId);
  const business = await tx.business.findUniqueOrThrow({ where: { id: businessId }, select: { name: true, currency: true } });
  const base = { format: 1 as const, kind, currency: business.currency, business: business.name,
    warehouse: `${warehouse.name} (${warehouse.code})`, references: [] as string[], totals: [] as DocumentSnapshot["totals"] };
  const legacy = warehouseId === defaultWarehouseId(businessId);
  const scope = { id, businessId, OR: [{ warehouseId }, ...(legacy ? [{ warehouseId: null }] : [])] };
  const unavailable = () => new Error("Source document not found in this warehouse or access denied");
  const legacyReference = (number: string | null, label: string) => number ? [`${label} ${number}`] : [];
  switch (source.sourceType) {
    case "SALE": {
      const row = await tx.sale.findFirst({ where: scope, include: { party,
        channelOrder: { select: { currency: true, externalOrderId: true, channel: { select: { name: true } } } },
        items: { ...items, include: { product, fulfillmentLine: { select: { cancelled: true } } } } } });
      if (!row) throw unavailable();
      const channel = row.channelOrder;
      const lines = row.items.flatMap((item) => {
        const quantity = row.warehouseId ? item.quantity - (item.fulfillmentLine?.cancelled ?? item.cancelledQuantity) : item.quantity;
        if (!quantity) return [];
        const source = sourceAmountsSchema.safeParse(item.sourceAmounts);
        if (!source.success) return [lineItem(item, businessId, quantity, item)];
        const line = lineItem(item, businessId, quantity, { unitPrice: item.unitPrice });
        const currency = channel?.currency ?? base.currency;
        return [{ ...line, description: [line.description,
          `Source discount ${source.data.discount} ${currency} · source tax ${source.data.tax} ${currency}`].filter(Boolean).join("\n") }];
      });
      return { document: { ...base, currency: channel?.currency ?? base.currency, source: `Sale #${row.saleNumber}`,
        date: date(row.saleDate), party: partyText(row.party, businessId),
        references: [...legacyReference(row.invoiceNumber, "Billing reference"), ...(row.dueDate ? [`Due ${date(row.dueDate)}`] : []),
          ...(channel ? [`${channel.channel.name} order ${channel.externalOrderId}`] : [])],
        ...(row.shipTo ? { shipping: row.shipTo } : {}),
        lines, totals: totals(kind === "INVOICE" ? row : { ...row, paidAmount: undefined, balanceAmount: undefined }),
        ...(row.notes ? { notes: row.notes } : {}) }, issuable: row.status !== "CANCELLED" && lines.length > 0,
        customerPartyId: row.party?.businessId === businessId && row.party.type !== "SUPPLIER" ? row.party.id : undefined };
    }
    case "PURCHASE": {
      const row = await tx.purchase.findFirst({ where: scope, include: { party,
        items: { ...items, include: { product, dropshipLine: { select: { ordered: true, released: true } } } } } });
      if (!row) throw unavailable();
      const lines = row.items.map((item) => lineItem(item, businessId, item.dropshipLine
        ? item.dropshipLine.ordered - item.dropshipLine.released : item.quantity, item)).filter((line) => line.quantity !== "0");
      const orderTotals = row.warehouseId ? row.items.reduce((sum, item) => {
        if (!item.dropshipLine) throw new Error("The supplier order quantity is unavailable");
        const priced = pricedQuantity(item, item.dropshipLine.ordered - item.dropshipLine.released);
        return { subtotal: sum.subtotal.plus(priced.subtotal), discountAmount: sum.discountAmount.plus(priced.discountAmount),
          taxAmount: sum.taxAmount.plus(priced.taxAmount), totalAmount: sum.totalAmount.plus(priced.totalAmount) };
      }, { subtotal: new Decimal(0), discountAmount: new Decimal(0), taxAmount: new Decimal(0), totalAmount: new Decimal(0) })
        : { ...row, paidAmount: undefined, balanceAmount: undefined };
      return { document: { ...base, source: `Purchase #${row.purchaseNumber}`, date: date(row.purchaseDate), party: partyText(row.party, businessId),
        references: legacyReference(row.invoiceNumber, "Supplier invoice reference"), lines, totals: totals(orderTotals),
        ...(row.notes ? { notes: row.notes } : {}) }, issuable: row.status !== "CANCELLED" && lines.length > 0 };
    }
    case "FULFILLMENT_ORDER": {
      const row = await tx.fulfillmentOrder.findFirst({ where: { id, businessId, warehouseId }, include: { customer: party, lines: items } });
      if (!row) throw unavailable();
      const lines = row.lines.filter((item) => item.ordered > item.cancelled).map((item) => lineItem(item, businessId, item.ordered - item.cancelled));
      return { document: { ...base, source: `Fulfillment order #${row.number}`, date: date(row.confirmedAt), party: partyText(row.customer, businessId),
        references: row.promisedOn ? [`Promised ${date(row.promisedOn)}`] : [], lines }, issuable: lines.length > 0 };
    }
    case "REPLENISHMENT_ORDER": {
      const row = await tx.replenishmentOrder.findFirst({ where: { id, businessId, warehouseId }, include: { supplier: party, lines: items } });
      if (!row) throw unavailable();
      const lines = row.lines.map((item) => lineItem(item, businessId, item.ordered));
      return { document: { ...base, source: `Replenishment order #${row.number}`, date: date(row.createdAt), party: partyText(row.supplier, businessId), lines }, issuable: lines.length > 0 };
    }
    case "QUOTATION": {
      if (!legacy) throw unavailable();
      const row = await tx.quotation.findFirst({ where: { id, businessId }, include: { party, items } });
      if (!row) throw unavailable();
      const lines = row.items.map((item) => lineItem(item, businessId, item.quantity, item));
      return { document: { ...base, source: `Quotation #${row.quotationNumber}`, date: date(row.quotationDate), party: partyText(row.party, businessId),
        references: row.validUntil ? [`Valid until ${date(row.validUntil)}`] : [], lines, totals: totals(row),
        ...(row.notes ? { notes: row.notes } : {}), ...(row.termsConditions ? { terms: row.termsConditions } : {}) }, issuable: lines.length > 0 };
    }
    case "RETURN": {
      if (!legacy) throw unavailable();
      const row = await tx.return.findFirst({ where: { id, businessId, OR: [{ saleId: null }, { sale: { businessId, warehouseId: null } }] },
        include: { sale: { include: { party } }, items } });
      if (!row) throw unavailable();
      const lines = row.items.map((item) => lineItem(item, businessId, item.quantity, item));
      return { document: { ...base, source: `Return #${row.returnNumber}`, date: date(row.returnDate), party: partyText(row.sale?.party, businessId),
        lines, notes: row.reason, references: [`Return status ${row.status}`], totals: [{ label: "Return total", amount: amount(row.totalAmount) }] },
        issuable: lines.length > 0 && (row.status === "APPROVED" || row.status === "COMPLETED") };
    }
  }
}
