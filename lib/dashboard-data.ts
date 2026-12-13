import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { defaultWarehouseId, resolveWarehouseActor, warehouseScope } from "@/lib/warehouse-access";

export async function readDashboardSales(
  db: PrismaClient, identity: { userId?: string; businessId?: string }, now = new Date(),
) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 30);

  return db.$transaction(async (tx) => {
    const actor = await resolveWarehouseActor(tx, identity.userId, identity.businessId);
    const { businessId } = actor;
    const business = await tx.business.findUniqueOrThrow({ where: { id: businessId }, select: { currency: true } });
    const warehouses = await tx.warehouse.findMany({ where: warehouseScope(actor), select: { id: true } });
    const warehouseIds = warehouses.map(({ id }) => id);
    const legacy = warehouseIds.includes(defaultWarehouseId(businessId));
    const scopes: Prisma.SaleWhereInput[] = [{ warehouseId: { in: warehouseIds } }];
    if (legacy) scopes.push({ warehouseId: null });

    const totals = { sales: new Decimal(0), paid: new Decimal(0), balance: new Decimal(0), count: 0 };
    const rows = warehouseIds.length ? await tx.$queryRaw<{
      day: string; sales: Decimal; paid: Decimal; balance: Decimal; count: number;
    }[]>`
      SELECT to_char("saleDate", 'YYYY-MM-DD') AS day, sum("totalAmount") AS sales,
             sum("paidAmount") AS paid, sum("balanceAmount") AS balance, count(*)::int AS count
      FROM sales
      WHERE "businessId" = ${businessId}
        AND ("warehouseId" = ANY(${warehouseIds}::text[]) OR (${legacy} AND "warehouseId" IS NULL))
        AND "saleDate" >= ${start} AND "saleDate" < ${end} AND status <> 'CANCELLED'
      GROUP BY day
    ` : [];
    for (const row of rows) {
      totals.sales = totals.sales.plus(row.sales);
      totals.paid = totals.paid.plus(row.paid);
      totals.balance = totals.balance.plus(row.balance);
      totals.count += row.count;
    }
    const byDate = new Map(rows.map((row) => [row.day, row.sales]));
    const chart = Array.from({ length: 30 }, (_, index) => {
      const day = new Date(start);
      day.setUTCDate(day.getUTCDate() + index);
      const date = day.toISOString().slice(0, 10);
      return { date, sales: byDate.get(date)?.toNumber() ?? 0 };
    });
    const recent = await tx.sale.findMany({
      where: { businessId, OR: scopes }, orderBy: [{ saleDate: "desc" }, { id: "desc" }], take: 5,
      select: { id: true, saleNumber: true, totalAmount: true, paidAmount: true, balanceAmount: true,
        status: true, party: { select: { name: true, businessId: true } } },
    });
    return {
      ...business, warehouseCount: warehouses.length, chart,
      summary: { sales: totals.sales.toFixed(2), paid: totals.paid.toFixed(2), balance: totals.balance.toFixed(2), count: totals.count },
      recent: recent.map(({ party, ...sale }) => ({
        id: sale.id, number: sale.saleNumber, customer: party?.businessId === businessId ? party.name : "Walk-in customer",
        total: sale.totalAmount.toFixed(2), orderStatus: sale.status,
        paymentStatus: sale.balanceAmount.lte(0) ? "Paid" : sale.paidAmount.gt(0) ? "Part paid" : "Unpaid",
      })),
    };
  }, { isolationLevel: "RepeatableRead" });
}

export type DashboardSales = Awaited<ReturnType<typeof readDashboardSales>>;
