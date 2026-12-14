import { getTaggedReportAction } from "@/actions/reporting-tags";
import { csvAmount, csvCell } from "@/lib/csv";
import { reportTarget } from "@/lib/reporting-tags";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const target = reportTarget.safeParse(query.get("target"));
  if (!target.success) return new Response("Choose a report type", { status: 400, headers });
  const result = await getTaggedReportAction({ target: target.data, warehouseId: query.get("warehouse") ?? undefined,
    from: query.get("from") ?? undefined, to: query.get("to") ?? undefined, valueIds: query.getAll("value"), groupBy: query.getAll("group") });
  if (!result.data) return new Response(result.error, { status: result.status, headers });
  const { groupBy, groups, rows, categories } = result.data;
  const grouped = query.get("format") === "groups";
  const lines = grouped ? [
    [...(groupBy.length ? groupBy : ["Group"]), "Records", "Currency", "Amount"].map(csvCell).join(","),
    ...groups.map((row) => [...(row.labels.length ? row.labels : ["All records"]), row.count, row.currency].map(csvCell)
      .concat(csvAmount(row.amount)).join(",")),
  ] : [
    ["Reference", "Warehouse", "Date", "Currency", "Amount", ...categories.map(({ name }) => name), "Tags at assignment"].map(csvCell).join(","),
    ...rows.map((row) => [row.reference, row.warehouse, row.date, row.currency].map(csvCell).concat(csvAmount(row.amount),
      categories.map(({ id }) => csvCell(row.tags.filter((tag) => tag.categoryId === id)
        .map((tag) => `${tag.currentName}${tag.archived ? " (archived)" : ""}`).join(" | "))),
      csvCell(row.tags.map((tag) => `${tag.categoryName}: ${tag.valueName}`).join(" | "))).join(",")),
  ];
  return new Response(lines.join("\r\n"), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${grouped ? "tagged-groups" : "tagged-records"}.csv"` } });
}
