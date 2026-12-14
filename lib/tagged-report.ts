import type { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { cents } from "@/lib/commercial-money";
import { listTagSources, tagWarehouses } from "@/lib/reporting-tag-records";
import { readTagCategories, tagTargetAllowed } from "@/lib/reporting-tag-store";
import { recordedTags, taggedReportInput, type TaggedReportInput } from "@/lib/reporting-tags";
import type { WarehouseActor } from "@/lib/warehouse-access";

export async function readTaggedReport(tx: Prisma.TransactionClient, actor: WarehouseActor, input: TaggedReportInput) {
  const query = taggedReportInput.parse(input);
  if (!tagTargetAllowed(actor, query.target)) throw new Error("Business administrator access is required for this report");
  const categories = await readTagCategories(tx, actor, query.target);
  const categoryById = new Map(categories.map((category) => [category.id, category]));
  const valueById = new Map(categories.flatMap((category) => category.values.map((value) => [value.id, { category, value }] as const)));
  const groups = query.groupBy.map((id) => {
    const category = categoryById.get(id);
    if (!category) throw new Error("A grouping category is outside this business or does not apply to this report");
    return category;
  });
  const filters = new Map<string, string[]>();
  for (const id of query.valueIds) {
    const entry = valueById.get(id);
    if (!entry) throw new Error("A filter value is outside this business or does not apply to this report");
    const column = filters.get(entry.category.id) ?? [];
    column.push(id);
    filters.set(entry.category.id, column);
  }
  const utc = (value: string) => new Date(`${value}T00:00:00.000Z`);
  const date = { gte: query.from ? utc(query.from) : undefined,
    lt: query.to ? new Date(utc(query.to).valueOf() + 86_400_000) : undefined };
  const [records, warehouses] = await Promise.all([
    listTagSources(tx, actor, query.target, { warehouseId: query.warehouseId, date, report: true, take: 5001 }),
    tagWarehouses(tx, actor),
  ]);
  if (records.length > 5000) throw new Error("This report covers more than 5,000 records. Narrow the date range or choose one warehouse.");
  const stored = await tx.reportingTagSet.findMany({ where: { businessId: actor.businessId, target: query.target,
    recordId: { in: records.map(({ id }) => id) } }, select: { recordId: true, selections: true } });
  const tagsByRecord = new Map(stored.map(({ recordId, selections }) => [recordId, recordedTags.parse(selections)]));
  const warehouseById = new Map(warehouses.map(({ id, code }) => [id, code]));
  const buckets = new Map<string, { labels: string[]; currency: string; count: number; amount: Decimal | null }>();
  const totals = new Map<string, Decimal>();
  const rows = [];
  for (const record of records) {
    const tags = tagsByRecord.get(record.id) ?? [];
    const ids = new Set(tags.map(({ valueId }) => valueId));
    if (![...filters.values()].every((alternatives) => alternatives.some((id) => ids.has(id)))) continue;
    const labels = tags.map((selection) => {
      const entry = valueById.get(selection.valueId);
      return { ...selection, currentName: entry?.value.name ?? selection.valueName, archived: !!entry?.value.archivedAt };
    });
    const groupValues = groups.map(({ id }) => labels.filter((value) => value.categoryId === id)
      .sort((a, b) => a.valueId.localeCompare(b.valueId)));
    const currency = record.currency ?? "";
    const key = JSON.stringify([currency, ...groupValues.map((group) => group.map(({ valueId }) => valueId))]);
    const bucket = buckets.get(key) ?? { labels: groupValues.map((group) => group.length
      ? group.map(({ currentName, archived }) => archived ? `${currentName} (archived)` : currentName).sort().join(" + ") : "Unassigned"),
    currency, count: 0, amount: record.amount === undefined ? null : new Decimal(0) };
    bucket.count++;
    if (record.amount !== undefined) {
      bucket.amount = (bucket.amount ?? new Decimal(0)).plus(record.amount);
      totals.set(currency, (totals.get(currency) ?? new Decimal(0)).plus(record.amount));
    }
    buckets.set(key, bucket);
    rows.push({ id: record.id, reference: record.label, warehouse: warehouseById.get(record.warehouseId ?? "") ?? "",
      date: record.date?.toISOString().slice(0, 10) ?? "", currency,
      amount: record.amount === undefined ? null : cents(record.amount).toFixed(2), tags: labels });
  }
  return {
    rows, categories: categories.map(({ id, name }) => ({ id, name })), groupBy: groups.map(({ name }) => name),
    groups: [...buckets.values()].sort((a, b) => a.labels.join(" / ").localeCompare(b.labels.join(" / ")) || a.currency.localeCompare(b.currency))
      .map(({ amount, ...bucket }) => ({ ...bucket, amount: amount === null ? null : cents(amount).toFixed(2) })),
    totals: [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: cents(amount).toFixed(2) })),
  };
}
