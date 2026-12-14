import "server-only";
import type { Prisma } from "@prisma/client";
import { issuedSnapshot } from "@/lib/document-layout";
import type { CustomerScope } from "@/lib/customer-portal/documents";
import { invoiceSaleFields, publishedInvoices } from "@/lib/customer-portal/documents";
import { payableBalance } from "@/lib/customer-portal/payments";

type DB = Prisma.TransactionClient;
export const portalPageSize = 25;
const pagination = (page: number) => ({ take: portalPageSize + 1, skip: (page - 1) * portalPageSize });

export async function readPortalOrders(tx: DB, { businessId, partyId }: CustomerScope, page: number) {
  const [warehouse, sales] = await Promise.all([
    tx.fulfillmentOrder.findMany({ where: { businessId, customerId: partyId },
      orderBy: { number: "desc" }, ...pagination(page), select: { number: true, confirmedAt: true, promisedOn: true,
        lines: { select: { ordered: true, cancelled: true, fulfilled: true, product: { select: { name: true } } } },
      } }),
    tx.sale.findMany({ where: { businessId, partyId }, orderBy: { saleNumber: "desc" }, ...pagination(page), select: {
      saleNumber: true, saleDate: true, status: true, warehouseId: true,
      items: { where: { product: { businessId } }, select: { quantity: true, cancelledQuantity: true,
        fulfillmentLine: { select: { cancelled: true, fulfilled: true } }, product: { select: { name: true } } } },
    } }),
  ]);
  return { warehouse, sales };
}

export async function readPortalShipments(tx: DB, { businessId, partyId }: CustomerScope, page: number) {
  const shipments = await tx.warehousePackage.findMany({
    where: { businessId, order: { customerId: partyId, businessId }, shipment: { isNot: null },
      status: { in: ["SHIPPED", "DELIVERED"] } }, ...pagination(page), orderBy: { number: "desc" },
    select: { number: true, status: true, order: { select: { number: true } },
      shipment: { select: { carrier: true, tracking: true, shippedOn: true, lastDeliveryOn: true } },
      items: { select: { quantity: true, delivered: true } },
    },
  });
  const dropship = await tx.supplierShipment.findMany({ where: { line: { businessId, sale: { businessId, partyId } } },
    ...pagination(page), orderBy: [{ dispatchedAt: "desc" }, { id: "desc" }],
    select: { id: true, carrier: true, tracking: true, dispatchedAt: true, quantity: true, delivered: true, shortQuantity: true,
      line: { select: { sale: { select: { saleNumber: true } } } } },
  });
  return { shipments, dropship };
}

export async function readPortalInvoices(tx: DB, { businessId, partyId }: CustomerScope, page: number) {
  const scope = { businessId, partyId };
  const documents = await tx.issuedDocument.findMany({ where: publishedInvoices(scope),
    ...pagination(page), orderBy: [{ portalPublication: { publishedAt: "desc" } }, { id: "desc" }],
  });
  const sales = await tx.sale.findMany({ where: { ...scope, id: { in: documents.map(({ sourceId }) => sourceId) } },
    select: invoiceSaleFields });
  const byId = new Map(sales.map((sale) => [sale.id, sale]));
  const invoices = documents.slice(0, portalPageSize).flatMap((row) => {
    const sale = byId.get(row.sourceId);
    const snapshot = issuedSnapshot.safeParse(row.snapshot);
    if (!sale || !snapshot.success || snapshot.data.document.kind !== "INVOICE") return [];
    return [{ id: row.id, number: row.number, issuedAt: row.issuedAt, sale, currency: snapshot.data.document.currency.toUpperCase(),
      payable: !!payableBalance({ row, sale, snapshot: snapshot.data }) }];
  });
  const payments = await tx.portalPayment.findMany({ where: scope, ...pagination(page), orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, amountMinor: true, currency: true, status: true, document: { select: { number: true } },
      createdAt: true, refunds: { select: { amountMinor: true } },
    },
  });
  return { invoices, payments, more: documents.length > portalPageSize || payments.length > portalPageSize };
}

