import type { Prisma } from "@prisma/client";
import { recordedTags, type TagCategory, type TagTarget } from "@/lib/reporting-tags";
import type { WarehouseActor } from "@/lib/warehouse-access";

export function tagTargetAllowed(actor: WarehouseActor, target: TagTarget) {
  return actor.isAdmin || ["SALE", "PURCHASE", "FULFILLMENT_ORDER", "REPLENISHMENT_ORDER"].includes(target);
}

export async function readTagCategories(tx: Prisma.TransactionClient, actor: WarehouseActor, target?: TagTarget): Promise<TagCategory[]> {
  return tx.reportingTagCategory.findMany({
    where: { businessId: actor.businessId, ...(target ? { targets: { has: target } } : {}) },
    orderBy: [{ name: "asc" }, { id: "asc" }], select: {
      id: true, name: true, multiple: true, required: true, version: true, targets: true,
      values: { orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true, version: true, archivedAt: true } },
    },
  });
}

export async function saveTagSelections(tx: Prisma.TransactionClient, actor: WarehouseActor, input: {
  target: TagTarget; recordId: string; version: number; valueIds: string[]; operationId: string;
}) {
  const { businessId, actorId } = actor;
  const { target, recordId, version, valueIds, operationId } = input;
  const key = { businessId, target, recordId };
  const request = JSON.stringify([target, recordId, version, valueIds]);
  const replay = await tx.reportingTagRevision.findUnique({ where: { businessId_operationId: { businessId, operationId } } });
  if (replay) {
    if (replay.request !== request) throw new Error("This operation ID was used for different tag selections");
    return { applied: false, version: replay.version };
  }
  const current = await tx.reportingTagSet.findUnique({ where: { businessId_target_recordId: key } });
  if ((current?.version ?? 0) !== version) throw new Error("Tags changed in another session. Reload and review the latest selection.");
  const previous = new Map(recordedTags.parse(current?.selections ?? []).map((selection) => [selection.valueId, selection]));
  const categories = await readTagCategories(tx, actor, target);
  const candidates = new Map(categories.flatMap((category) => category.values.map((value) => [value.id, { category, value }] as const)));
  const selections = valueIds.map((valueId) => {
    const candidate = candidates.get(valueId);
    if (!candidate) throw new Error("A tag value is outside this business or does not apply to this record");
    const { category, value } = candidate;
    const assignment = previous.get(valueId);
    if (value.archivedAt && !assignment) throw new Error(`${value.name} is archived. Choose an active value.`);
    return assignment ?? { categoryId: category.id, valueId, categoryName: category.name, valueName: value.name };
  });
  for (const category of categories) {
    const count = selections.filter((selection) => selection.categoryId === category.id).length;
    if (category.required && count === 0) throw new Error(`${category.name} is required`);
    if (!category.multiple && count > 1) throw new Error(`Choose one value for ${category.name}`);
  }
  const next = version + 1;
  const set = await tx.reportingTagSet.upsert({ where: { businessId_target_recordId: key },
    create: { ...key, version: next, selections }, update: { version: next, selections }, select: { id: true } });
  await tx.reportingTagRevision.create({ data: { businessId, setId: set.id, actorId, operationId, request, version: next, selections } });
  return { applied: true, version: next };
}

// The enclosing source transaction owns the lock and its original operation ID.
export async function saveInitialTags(tx: Prisma.TransactionClient, actor: WarehouseActor, target: TagTarget,
  recordId: string, valueIds: string[] | undefined, operationId: string) {
  if (!valueIds?.length && !await tx.reportingTagCategory.count({
    where: { businessId: actor.businessId, targets: { has: target }, required: true },
  })) return;
  return saveTagSelections(tx, actor, { target, recordId, version: 0, valueIds: valueIds ?? [], operationId: `${operationId}:${target}` });
}
