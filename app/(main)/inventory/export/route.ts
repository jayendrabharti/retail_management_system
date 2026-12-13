import { getWarehouseInventoryAction } from "@/actions/warehouses";
import { csvCell } from "@/lib/csv";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const result = await getWarehouseInventoryAction({
    warehouseId: query.get("warehouse") ?? undefined, search: query.get("q") ?? undefined,
  });
  if (!result.data) return new Response(result.error, { headers, status: result.status });
  const rows = [
    "Warehouse,Product,SKU,On hand,Reserved,Available",
    ...result.data.map((row) => [row.warehouse.code, row.product.name, row.product.sku,
      row.quantity, row.reservedQty, row.availableQty].map(csvCell).join(",")),
  ];
  return new Response(rows.join("\r\n"), { headers: {
    ...headers, "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="inventory.csv"',
  } });
}
