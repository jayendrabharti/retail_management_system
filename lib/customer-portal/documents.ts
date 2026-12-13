import "server-only";
import { Decimal } from "@prisma/client/runtime/client";
import type { Prisma } from "@prisma/client";
import { documentNumber, gallerySettings, issuedSnapshot } from "@/lib/document-layout";
import { PortalError, portalId } from "@/lib/customer-portal/access";

type DB = Prisma.TransactionClient;
export type CustomerScope = { businessId: string; partyId: string };
export const publishedInvoices = ({ businessId, partyId }: CustomerScope) => ({
  businessId, portalPartyId: partyId, portalPublication: { is: { withdrawnAt: null } }, kind: "INVOICE", sourceType: "SALE",
} satisfies Prisma.IssuedDocumentWhereInput);

export const invoiceSaleFields = { id: true, invoiceNumber: true, partyId: true, saleNumber: true, saleDate: true, dueDate: true,
  warehouseId: true, status: true, totalAmount: true, paidAmount: true, balanceAmount: true,
  channelOrder: { select: { id: true, currency: true } }, business: { select: { currency: true } },
} satisfies Prisma.SaleSelect;

export async function portalInvoice(db: DB, scope: CustomerScope, id: string) {
  if (!portalId.test(id)) return null;
  const row = await db.issuedDocument.findFirst({ where: { ...publishedInvoices(scope), id } });
  if (!row) return null;
  const sale = await db.sale.findFirst({ where: { id: row.sourceId, businessId: scope.businessId, partyId: scope.partyId },
    select: invoiceSaleFields });
  const parsed = issuedSnapshot.safeParse(row.snapshot);
  if (!sale || !parsed.success || parsed.data.document.kind !== "INVOICE") return null;
  return { row, sale, snapshot: parsed.data };
}

export function documentTotal(snapshot: { document: { totals: { label: string; amount: string }[] } }) {
  const total = snapshot.document.totals.find((line) => line.label === "Total")?.amount;
  return total && /^\d+\.\d{2}$/.test(total) ? new Decimal(total) : null;
}

export async function setInvoicePublication(tx: DB, businessId: string, id: string, publish: boolean, actorId: string) {
  const doc = await tx.issuedDocument.findFirst({ where: { id, businessId, kind: "INVOICE", sourceType: "SALE" } });
  if (!doc) throw new PortalError("Issued invoice was not found in this business.");
  if (!publish) {
    await tx.portalInvoicePublication.updateMany({ where: { documentId: id, withdrawnAt: null },
      data: { withdrawnAt: new Date(), actorId } });
    return;
  }
  const sale = await tx.sale.findFirst({ where: { id: doc.sourceId, businessId, partyId: doc.portalPartyId ?? "",
    party: { businessId, isActive: true, type: { not: "SUPPLIER" } } }, select: invoiceSaleFields });
  if (!sale || !doc.portalPartyId) throw new PortalError("Issue a replacement invoice that captures the current customer before publishing.");
  const snapshot = issuedSnapshot.safeParse(doc.snapshot);
  if (!snapshot.success || snapshot.data.document.kind !== "INVOICE") throw new PortalError("The issued invoice snapshot is invalid.");
  const latest = await tx.issuedDocument.findFirst({ where: { businessId, kind: "INVOICE", sourceType: "SALE",
    sourceId: sale.id, warehouseId: doc.warehouseId }, orderBy: { revision: "desc" }, select: { id: true } });
  if (latest?.id !== id || sale.status === "CANCELLED" || !documentTotal(snapshot.data)?.eq(sale.totalAmount)) {
    throw new PortalError("Publish the latest invoice that matches this active billing record.");
  }
  const now = new Date();
  await tx.portalInvoicePublication.updateMany({ where: { withdrawnAt: null, document: { businessId, kind: "INVOICE",
    sourceType: "SALE", sourceId: sale.id, id: { not: id } } }, data: { withdrawnAt: now, actorId } });
  const current = await tx.portalInvoicePublication.findUnique({ where: { documentId: id } });
  if (!current || current.withdrawnAt) await tx.portalInvoicePublication.upsert({ where: { documentId: id },
    create: { documentId: id, publishedAt: now, actorId }, update: { publishedAt: now, withdrawnAt: null, actorId } });
}

export function customerInvoiceCopy(invoice: NonNullable<Awaited<ReturnType<typeof portalInvoice>>>) {
  const { document, template } = invoice.snapshot;
  return {
    number: documentNumber("INVOICE", invoice.row.number),
    document: {
      format: 1 as const, kind: "INVOICE" as const, source: document.source, date: document.date,
      business: document.business, warehouse: "", party: document.party, currency: document.currency,
      references: document.references.filter((reference) => /^(Billing reference |Due )/.test(reference)),
      totals: document.totals, lines: document.lines.map(({ item, sku, quantity, unitPrice, discount, tax }) =>
        ({ item, sku, quantity, unitPrice, discount, tax })),
    },
    template: { id: null, name: "Customer copy", version: template.version,
      settings: { ...gallerySettings("INVOICE", template.settings.layout), accent: template.settings.accent,
        font: template.settings.font, showWarehouse: false, showSourceNotes: false,
        columns: template.settings.columns.filter((column) => column !== "description") } },
  };
}

