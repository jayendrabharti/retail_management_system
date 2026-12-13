import type { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { pricedQuantity } from "@/lib/commercial-money";
import { issuedSnapshot, documentNumber } from "@/lib/document-layout";
import type { TagTarget } from "@/lib/reporting-tags";
import { tagTargetAllowed } from "@/lib/reporting-tag-store";
import { defaultWarehouseId, requireWarehouse, warehouseScope, type WarehouseActor } from "@/lib/warehouse-access";

type Tx = Prisma.TransactionClient;
export type TagSource = { id: string; label: string; warehouseId: string | null; date?: Date; amount?: Decimal; currency?: string; creditRecorded?: boolean };
type Options = { id?: string; warehouseId?: string; search?: string; date?: { gte?: Date; lt?: Date }; report?: boolean; take: number };

export async function tagWarehouses(tx: Tx, actor: WarehouseActor) {
  return tx.warehouse.findMany({ where: warehouseScope(actor), orderBy: { code: "asc" }, select: { id: true, name: true, code: true } });
}

export async function listTagSources(tx: Tx, actor: WarehouseActor, target: TagTarget, options: Options): Promise<TagSource[]> {
  if (!tagTargetAllowed(actor, target)) throw new Error("Business administrator access is required for this record type");
  const { businessId } = actor;
  const { date, take } = options;
  const owned = { businessId, ...(options.id ? { id: options.id } : {}) };
  const search = options.search ? { contains: options.search, mode: "insensitive" as const } : undefined;
  if (target === "CUSTOMER" || target === "VENDOR") {
    const rows = await tx.party.findMany({ where: { ...owned, name: search,
      type: { in: [target === "CUSTOMER" ? "CUSTOMER" : "SUPPLIER", "BOTH"] } },
    take, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true } });
    return rows.map(({ id, name }) => ({ id, label: name, warehouseId: null }));
  }
  if (target === "ITEM") {
    const rows = await tx.product.findMany({ where: { ...owned, ...(search ? { OR: [{ name: search }, { sku: search }] } : {}) },
      take, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true, sku: true } });
    return rows.map(({ id, name, sku }) => ({ id, label: `${name} · ${sku}`, warehouseId: null }));
  }

  const warehouses = await tagWarehouses(tx, actor);
  if (options.warehouseId && !warehouses.some((warehouse) => warehouse.id === options.warehouseId)) {
    throw new Error("Warehouse not found or access denied");
  }
  const ids = options.warehouseId ? [options.warehouseId] : warehouses.map((warehouse) => warehouse.id);
  const legacy = defaultWarehouseId(businessId);
  const scope = { OR: [{ warehouseId: { in: ids } }, ...(ids.includes(legacy) ? [{ warehouseId: null }] : [])] };
  const currency = actor.isAdmin && options.report && (target === "SALE" || target === "PURCHASE")
    ? (await tx.business.findUniqueOrThrow({ where: { id: businessId }, select: { currency: true } })).currency : undefined;

  switch (target) {
    case "SALE": {
      const rows = await tx.sale.findMany({ where: { ...owned, ...scope, saleDate: date, ...(options.report ? { status: { not: "CANCELLED" } } : {}) },
        take, orderBy: [{ saleDate: "desc" }, { id: "asc" }], select: { id: true, saleNumber: true, warehouseId: true,
          saleDate: true, totalAmount: !!currency } });
      return rows.map((row) => ({ id: row.id, label: `Sale #${row.saleNumber}`, date: row.saleDate, warehouseId: row.warehouseId ?? legacy,
        ...(currency ? { currency, amount: row.totalAmount } : {}) }));
    }
    case "PURCHASE": {
      const rows = await tx.purchase.findMany({ where: { ...owned, ...scope, purchaseDate: date, ...(options.report ? { status: { not: "CANCELLED" } } : {}) },
        take, orderBy: [{ purchaseDate: "desc" }, { id: "asc" }], select: { id: true, purchaseNumber: true, warehouseId: true,
          purchaseDate: true, totalAmount: !!currency } });
      const quotes = new Map<string, Decimal>();
      if (currency) {
        const lines = await tx.dropshipPurchaseLine.findMany({ where: { businessId, purchaseId: { in: rows.filter((row) => row.warehouseId).map((row) => row.id) } },
          select: { purchaseId: true, ordered: true, released: true, purchaseItem: { select: { unitPrice: true, taxRate: true, discount: true } } } });
        for (const line of lines) {
          const amount = pricedQuantity(line.purchaseItem, line.ordered - line.released).totalAmount;
          quotes.set(line.purchaseId, (quotes.get(line.purchaseId) ?? new Decimal(0)).plus(amount));
        }
      }
      return rows.map((row) => ({ id: row.id, label: `Purchase #${row.purchaseNumber}`, date: row.purchaseDate, warehouseId: row.warehouseId ?? legacy,
        ...(currency ? { currency, amount: row.warehouseId ? quotes.get(row.id) ?? new Decimal(0) : row.totalAmount } : {}) }));
    }
    case "FULFILLMENT_ORDER": {
      const rows = await tx.fulfillmentOrder.findMany({ where: { ...owned, warehouseId: { in: ids }, confirmedAt: date },
        take, orderBy: [{ confirmedAt: "desc" }, { id: "asc" }], select: { id: true, number: true, warehouseId: true, confirmedAt: true } });
      return rows.map((row) => ({ id: row.id, label: `Fulfillment order #${row.number}`, date: row.confirmedAt, warehouseId: row.warehouseId }));
    }
    case "REPLENISHMENT_ORDER": {
      const rows = await tx.replenishmentOrder.findMany({ where: { ...owned, warehouseId: { in: ids }, createdAt: date },
        take, orderBy: [{ createdAt: "desc" }, { id: "asc" }], select: { id: true, number: true, warehouseId: true, createdAt: true } });
      return rows.map((row) => ({ id: row.id, label: `Replenishment order #${row.number}`, date: row.createdAt, warehouseId: row.warehouseId }));
    }
    case "INVOICE": {
      const rows = await tx.issuedDocument.findMany({ where: { ...owned, kind: "INVOICE", warehouseId: { in: ids }, issuedAt: date,
        ...(options.report ? { replacements: { none: {} } } : {}) }, take, orderBy: [{ issuedAt: "desc" }, { id: "asc" }],
        select: { id: true, number: true, warehouseId: true, issuedAt: true, snapshot: !!options.report } });
      return rows.map((row) => {
        const document = options.report ? issuedSnapshot.parse(row.snapshot).document : undefined;
        const total = document?.totals.find(({ label }) => label === "Total")?.amount;
        if (options.report && total === undefined) throw new Error("An issued invoice is missing its source total");
        return { id: row.id, label: documentNumber("INVOICE", row.number), date: row.issuedAt, warehouseId: row.warehouseId,
          ...(total !== undefined ? { amount: new Decimal(total), currency: document?.currency } : {}) };
      });
    }
    case "CREDIT": {
      if (!ids.includes(legacy)) return [];
      const rows = await tx.return.findMany({ where: { ...owned, status: { in: ["APPROVED", "COMPLETED"] },
        OR: [{ saleId: null }, { sale: { businessId, warehouseId: null } }],
        ...(options.report ? { reportingCredit: { is: { businessId, recordedAt: date } } } : {}) }, take,
        orderBy: [{ returnDate: "desc" }, { id: "asc" }], select: { id: true, returnNumber: true, returnDate: true,
          reportingCredit: { select: { amount: true, currency: true, recordedAt: true } } } });
      return rows.map((row) => ({ id: row.id, warehouseId: legacy, creditRecorded: !!row.reportingCredit,
        label: `Return #${row.returnNumber}${row.reportingCredit ? "" : " · Eligible return"}`,
        date: row.reportingCredit?.recordedAt ?? row.returnDate,
        amount: row.reportingCredit?.amount, currency: row.reportingCredit?.currency }));
    }
  }
}

export async function requireTagSource(tx: Tx, actor: WarehouseActor, target: TagTarget, id: string, edit = false) {
  const [record] = await listTagSources(tx, actor, target, { id, take: 1 });
  if (!record) throw new Error("Record not found or warehouse access denied");
  if (edit && record.warehouseId) {
    const permission = target === "PURCHASE" || target === "REPLENISHMENT_ORDER" ? "canReceive" : "canPack";
    await requireWarehouse(tx, actor, record.warehouseId, permission);
  }
  return record;
}

export async function recordReportingCredit(tx: Tx, actor: WarehouseActor, returnId: string) {
  const source = await tx.return.findFirst({ where: { id: returnId, businessId: actor.businessId, status: { in: ["APPROVED", "COMPLETED"] } },
    select: { totalAmount: true, business: { select: { currency: true } } } });
  if (!source || !source.totalAmount.isPositive()) throw new Error("An approved return with a positive value is required");
  await tx.reportingReturnCredit.create({ data: { returnId, businessId: actor.businessId, amount: source.totalAmount,
    currency: source.business.currency, recordedBy: actor.actorId } });
}
