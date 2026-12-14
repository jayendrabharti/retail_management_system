import "server-only";

import type { EdiPartner, Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { pricedQuantity } from "@/lib/commercial-money";
import { isolatedFixturesEnabled } from "@/lib/fixture-environment";
import { readDocumentSource } from "@/lib/document-data";
import { documentNumber, issuedSnapshot, type DocumentSnapshot } from "@/lib/document-layout";
import { defaultWarehouseId, requireWarehouse, resolveWarehouseActor, type WarehouseActor } from "@/lib/warehouse-access";
import { ediCodes, fixtureBody, type FixtureBody, type Mapping, type SourceSelection } from "@/lib/edi/contracts";

type Tx = Prisma.TransactionClient;
type Links = Pick<Prisma.EdiMessageUncheckedCreateInput, "saleId" | "purchaseId" | "invoiceId" | "packageId">;
export class EdiError extends Error {
  constructor(public code: string, message = ediCodes[code] ?? "The EDI request could not be completed") { super(message); }
}

export function ediFixtureEnabled() {
  return process.env.SEED_EDI_TEST_ENABLED === "1" && isolatedFixturesEnabled();
}

export async function ediAdministrator(tx: Tx, authId: string | undefined, businessId: string) {
  const actor = await resolveWarehouseActor(tx, authId, businessId).catch((error: unknown) => {
    if (error instanceof Error && !error.name.startsWith("Prisma")) throw new EdiError("ACCESS_CHANGED");
    throw error;
  });
  if (!actor.isAdmin) throw new EdiError("ACCESS_CHANGED", "Business administrator access is required for EDI");
  return actor;
}

export async function requirePartnerScope(tx: Tx, actor: WarehouseActor, partner: EdiPartner, activeOnly = true) {
  if (partner.businessId !== actor.businessId) throw new EdiError("ROUTING");
  try { await requireWarehouse(tx, actor, partner.warehouseId); }
  catch (error) {
    if (error instanceof Error && error.message === "Warehouse not found or access denied") throw new EdiError("ROUTING");
    throw error;
  }
  const customer = await tx.party.findFirst({ where: { id: partner.customerId, businessId: actor.businessId,
    ...(activeOnly ? { isActive: true } : {}), type: { in: ["CUSTOMER", "BOTH"] } }, select: { id: true } });
  const vendor = partner.vendorId ? await tx.party.findFirst({ where: { id: partner.vendorId, businessId: actor.businessId,
    ...(activeOnly ? { isActive: true } : {}), type: { in: ["SUPPLIER", "BOTH"] } }, select: { id: true } }) : true;
  if (!customer || !vendor) throw new EdiError("ROUTING");
}

function orderScope(partner: EdiPartner) {
  return { businessId: partner.businessId, OR: [{ warehouseId: partner.warehouseId },
    ...(partner.warehouseId === defaultWarehouseId(partner.businessId) ? [{ warehouseId: null }] : [])] };
}

export async function assertEdiLinksScope(tx: Tx, partner: EdiPartner, links: Links) {
  const scope = orderScope(partner);
  if (links.saleId && !await tx.sale.findFirst({ where: { ...scope, id: links.saleId, partyId: partner.customerId }, select: { id: true } })) {
    throw new EdiError("ROUTING");
  }
  if (links.purchaseId && (!partner.vendorId || !await tx.purchase.findFirst({
    where: { ...scope, id: links.purchaseId, partyId: partner.vendorId }, select: { id: true },
  }))) {
    throw new EdiError("ROUTING");
  }
  if (links.invoiceId) {
    const invoice = await tx.issuedDocument.findFirst({ where: { id: links.invoiceId,
      businessId: partner.businessId, warehouseId: partner.warehouseId, kind: "INVOICE", sourceType: "SALE",
      ...(links.saleId ? { sourceId: links.saleId } : {}),
    }, select: { sourceId: true } });
    if (!invoice || !await tx.sale.findFirst({ where: { ...scope, id: invoice.sourceId, partyId: partner.customerId },
      select: { id: true } })) throw new EdiError("ROUTING");
  }
  if (links.packageId && !await tx.warehousePackage.findFirst({ where: { id: links.packageId,
    businessId: partner.businessId, warehouseId: partner.warehouseId, order: { customerId: partner.customerId },
  }, select: { id: true } })) throw new EdiError("ROUTING");
}

export async function listEdiSources(tx: Tx, partner: EdiPartner) {
  const scope = orderScope(partner);
  const [sales, purchases, invoices, packages] = await Promise.all([
    tx.sale.findMany({ where: { ...scope, partyId: partner.customerId, status: { not: "CANCELLED" } },
      select: { id: true, saleNumber: true }, orderBy: { saleNumber: "desc" }, take: 50 }),
    partner.vendorId ? tx.purchase.findMany({ where: { ...scope, partyId: partner.vendorId, status: { not: "CANCELLED" } },
      select: { id: true, purchaseNumber: true }, orderBy: { purchaseNumber: "desc" }, take: 50 }) : [],
    tx.issuedDocument.findMany({ where: { businessId: partner.businessId, warehouseId: partner.warehouseId,
      kind: "INVOICE", sourceType: "SALE", sourceId: { in: (await tx.sale.findMany({ where: { ...scope, partyId: partner.customerId },
        select: { id: true } })).map((sale) => sale.id) } },
      select: { id: true, number: true }, orderBy: { number: "desc" }, take: 50 }),
    tx.warehousePackage.findMany({ where: { businessId: partner.businessId, warehouseId: partner.warehouseId,
      order: { customerId: partner.customerId }, status: { in: ["SHIPPED", "DELIVERED"] } },
      select: { id: true, number: true }, orderBy: { number: "desc" }, take: 50 }),
  ]);
  return [
    ...sales.map(({ id, saleNumber }) => ({ id, source: "SALE" as const, label: `Sale #${saleNumber}` })),
    ...purchases.map(({ id, purchaseNumber }) => ({ id, source: "PURCHASE" as const, label: `Purchase #${purchaseNumber}` })),
    ...invoices.map(({ id, number }) => ({ id, source: "INVOICE" as const, label: documentNumber("INVOICE", number) })),
    ...packages.flatMap(({ id, number }) => [{ id, source: "SHIPMENT" as const, label: `Package #${number} shipment` },
      { id, source: "STATUS" as const, label: `Package #${number} status` }]),
  ];
}

async function sourceSnapshot(tx: Tx, actor: WarehouseActor, partner: EdiPartner, selection: SourceSelection) {
  const { source, sourceId: id } = selection;
  const scope = orderScope(partner);
  if (source === "INVOICE") {
    const issued = await tx.issuedDocument.findFirst({ where: { id, businessId: actor.businessId, warehouseId: partner.warehouseId,
      kind: "INVOICE", sourceType: "SALE" }, select: { id: true, sourceId: true, number: true, snapshot: true } });
    const sale = issued && await tx.sale.findFirst({ where: { ...scope, id: issued.sourceId, partyId: partner.customerId },
      select: { id: true, saleNumber: true } });
    if (!issued || !sale) throw new EdiError("ROUTING");
    return { document: issuedSnapshot.parse(issued.snapshot).document, documentId: documentNumber("INVOICE", issued.number),
      orderReference: `SALE-${sale.saleNumber}`, links: { invoiceId: id, saleId: sale.id } satisfies Links };
  }
  const warehouseId = partner.warehouseId;
  if (source === "SALE") {
    const sale = await tx.sale.findFirst({ where: { ...scope, id, partyId: partner.customerId, status: { not: "CANCELLED" } },
      select: { saleNumber: true, warehouseId: true, items: { orderBy: { id: "asc" }, include: { fulfillmentLine: { select: { cancelled: true } } } },
        ediMessages: { where: { businessId: partner.businessId, partnerId: partner.id, direction: "INBOUND", kind: "ORDER", state: "APPLIED" },
          select: { documentRef: true }, take: 1 } } });
    if (!sale) throw new EdiError("ROUTING");
    const { document, issuable } = await readDocumentSource(tx, actor, { warehouseId, kind: "SALES_ORDER", sourceType: "SALE", sourceId: id });
    if (!issuable) throw new EdiError("ROUTING");
    const prices = sale.items.flatMap((item) => {
      const units = item.quantity - (sale.warehouseId ? item.fulfillmentLine?.cancelled ?? item.cancelledQuantity : 0);
      if (!units) return [];
      const priced = pricedQuantity(item, units);
      return [{ subtotal: priced.subtotal, discount: priced.discountAmount, tax: priced.taxAmount }];
    });
    const totals = documentTotals(document)!;
    const checks = ["subtotal", "discount", "tax"] as const;
    const exact = checks.every((field) => prices.reduce((sum, price) => sum.plus(price[field]), new Decimal(0)).eq(totals[field]));
    const lineAmounts = exact ? prices.map(({ subtotal, discount, tax }) => ({
      subtotal: subtotal.toFixed(2), discount: discount.toFixed(2), tax: tax.toFixed(2),
    })) : undefined;
    return { document, documentId: `SALE-${sale.saleNumber}`, orderReference: sale.ediMessages[0]?.documentRef,
      links: { saleId: id } satisfies Links, lineAmounts };
  }
  const purchase = partner.vendorId && await tx.purchase.findFirst({ where: { ...scope, id, partyId: partner.vendorId,
    status: { not: "CANCELLED" } }, select: { purchaseNumber: true } });
  if (!purchase) throw new EdiError("ROUTING");
  const { document, issuable } = await readDocumentSource(tx, actor, { warehouseId, kind: "PURCHASE_ORDER", sourceType: "PURCHASE", sourceId: id });
  if (!issuable) throw new EdiError("ROUTING");
  return { document, documentId: `PURCHASE-${purchase.purchaseNumber}`, links: { purchaseId: id } satisfies Links };
}

function documentTotals(document: DocumentSnapshot): FixtureBody["totals"] {
  const entries = new Map(document.totals.map(({ label, amount }) => [label, amount]));
  if (!entries.has("Total")) throw new EdiError("TOTALS", "The selected document has no commercial total");
  return { subtotal: entries.get("Subtotal") ?? "0.00", discount: entries.get("Discount") ?? "0.00",
    tax: entries.get("Tax") ?? "0.00", shipping: entries.get("Shipping") ?? "0.00",
    rounding: entries.get("Rounding adjustment") ?? "0.00", total: entries.get("Total")! };
}

export async function buildEdiSource(tx: Tx, actor: WarehouseActor, partner: EdiPartner, mapping: Mapping,
  selection: SourceSelection): Promise<{ body: FixtureBody; links: Links }> {
  const bySku = new Map(mapping.map((row) => [row.localSku, row.externalSku]));
  const mappedSku = (sku: string | undefined) => {
    const result = sku && bySku.get(sku);
    if (!result) throw new EdiError("UNKNOWN_SKU");
    return result;
  };
  const { source, sourceId } = selection;
  if (source === "SHIPMENT" || source === "STATUS") {
    const parcel = await tx.warehousePackage.findFirst({ where: { id: sourceId, businessId: actor.businessId, warehouseId: partner.warehouseId,
      order: { customerId: partner.customerId }, status: { in: ["SHIPPED", "DELIVERED"] } }, include: {
      shipment: true, order: { select: { number: true } }, items: { orderBy: { lineId: "asc" },
        include: { line: { select: { saleItem: { select: { saleId: true } }, product: { select: { sku: true, businessId: true } } } } } },
    } });
    if (!parcel?.shipment || parcel.items.some((row) => row.line.product.businessId !== actor.businessId)) throw new EdiError("ROUTING");
    const { shipment } = parcel;
    const delivered = source === "STATUS" && parcel.status === "DELIVERED";
    const date = (delivered ? shipment.lastDeliveryOn ?? shipment.shippedOn : shipment.shippedOn).toISOString().slice(0, 10);
    const saleIds = new Set(parcel.items.map((row) => row.line.saleItem?.saleId).filter(Boolean));
    return { links: { packageId: parcel.id, saleId: saleIds.size === 1 ? [...saleIds][0] : undefined },
      body: fixtureBody.parse({ kind: source, documentId: `PACKAGE-${parcel.number}-${source}${delivered ? "-DELIVERED" : ""}`, location: partner.locationCode,
        orderReference: `FULFILLMENT-${parcel.order.number}`, date,
        lines: parcel.items.map((item, index) => ({ lineId: String(index + 1), sku: mappedSku(item.line.product.sku), quantity: item.quantity })),
        shipment: { date, status: delivered ? "DELIVERED" : "SHIPPED", carrier: shipment.carrier, tracking: shipment.tracking } }) };
  }
  const snapshot = await sourceSnapshot(tx, actor, partner, selection);
  const { document, documentId, orderReference, links } = snapshot;
  const lineAmounts = "lineAmounts" in snapshot ? snapshot.lineAmounts : undefined;
  return { links, body: fixtureBody.parse({ kind: source === "INVOICE" ? "INVOICE" : "ORDER", documentId, orderReference,
    location: partner.locationCode, date: document.date, currency: document.currency, totals: documentTotals(document),
    lines: document.lines.map((line, index) => ({ lineId: String(index + 1), sku: mappedSku(line.sku),
      quantity: Number(line.quantity), unitPrice: line.unitPrice, ...lineAmounts?.[index] })) }) };
}
