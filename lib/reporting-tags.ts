import { z } from "zod";

export const tagTarget = z.enum(["CUSTOMER", "VENDOR", "ITEM", "SALE", "PURCHASE", "FULFILLMENT_ORDER", "REPLENISHMENT_ORDER", "INVOICE", "CREDIT"]);
export type TagTarget = z.infer<typeof tagTarget>;
export const tagTargetLabels: Record<TagTarget, string> = {
  CUSTOMER: "Customer", VENDOR: "Vendor", ITEM: "Item", SALE: "Sales order", PURCHASE: "Purchase order",
  FULFILLMENT_ORDER: "Fulfillment order", REPLENISHMENT_ORDER: "Replenishment order", INVOICE: "Invoice", CREDIT: "Return credit",
};
export const reportTarget = tagTarget;
export const isCatalogTagTarget = (target: TagTarget) => target === "CUSTOMER" || target === "VENDOR" || target === "ITEM";
export const tagRecordId = z.string().trim().min(1).max(160);
export const tagId = z.string().uuid();
export const tagName = z.string().trim().min(1, "Enter a name").max(80);
export const tagSelection = z.array(tagId).max(150).transform((ids) => [...new Set(ids)].sort());
export const tagRecord = z.object({ target: tagTarget, recordId: tagRecordId });
export const recordedTags = z.array(z.object({ categoryId: tagId, valueId: tagId, categoryName: z.string(), valueName: z.string() }));
export type RecordedTag = z.infer<typeof recordedTags>[number];

export type TagCategory = {
  id: string; name: string; multiple: boolean; required: boolean; version: number; targets: TagTarget[];
  values: { id: string; name: string; version: number; archivedAt: Date | null }[];
};

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value && value >= "0001-01-01";
}, "Enter a valid date");

export const taggedReportInput = z.object({ target: reportTarget, warehouseId: tagRecordId.optional(), from: date.optional(), to: date.optional(),
  valueIds: tagSelection.default([]), groupBy: z.array(tagId).max(2).default([]),
}).refine(({ from, to }) => !from || !to || from <= to, "The start date must be on or before the end date")
  .refine(({ target, from, to, warehouseId }) => !isCatalogTagTarget(target) || !(from || to || warehouseId),
    "Catalog reports use business-wide records. Clear the date and warehouse filters.")
  .refine(({ groupBy }) => new Set(groupBy).size === groupBy.length, "Choose different grouping categories");
export type TaggedReportInput = z.input<typeof taggedReportInput>;

export function tagRecordUrl(target: TagTarget, recordId: string) {
  return `/analytics?${new URLSearchParams({ view: "assign", target, record: recordId })}`;
}

export function tagFieldsName(target: TagTarget) {
  return `reporting-tag-${target}`;
}

export function readTagFields(form: FormData, target: TagTarget) {
  return form.getAll(tagFieldsName(target)).map(String).filter(Boolean);
}

export function readOptionalTagFields(form: FormData, target: TagTarget) {
  const values = readTagFields(form, target);
  return values.length ? values : undefined;
}

export function tagReportQuery(input: TaggedReportInput) {
  const params = new URLSearchParams({ target: input.target });
  if (input.warehouseId) params.set("warehouse", input.warehouseId);
  if (input.from) params.set("from", input.from);
  if (input.to) params.set("to", input.to);
  input.valueIds?.forEach((value) => params.append("value", value));
  input.groupBy?.forEach((value) => params.append("group", value));
  return params;
}
