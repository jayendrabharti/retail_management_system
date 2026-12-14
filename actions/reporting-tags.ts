"use server";

import type { Prisma } from "@prisma/client";
import { z } from "zod";
import prisma from "@/prisma/client";
import { currentWarehouseActor, warehouseIdentity } from "@/lib/current-warehouse-access";
import { listTagSources, recordReportingCredit, requireTagSource, tagWarehouses } from "@/lib/reporting-tag-records";
import { readTagCategories, saveTagSelections, tagTargetAllowed } from "@/lib/reporting-tag-store";
import { recordedTags, tagId, tagName, tagRecord, tagRecordId, tagSelection, tagTarget, type TaggedReportInput } from "@/lib/reporting-tags";
import { readTaggedReport } from "@/lib/tagged-report";
import { lockBusinessStock, resolveWarehouseActor, warehouseScope, type WarehouseActor } from "@/lib/warehouse-access";

const createCategory = z.object({ id: tagId, name: tagName, multiple: z.boolean(), targets: z.array(tagTarget).min(1, "Choose at least one record type").max(9)
  .transform((targets) => [...new Set(targets)].sort()) });
const editCategory = z.object({ id: tagId, version: z.number().int().positive(), name: tagName, required: z.boolean() });
const saveValue = z.object({ id: tagId, categoryId: tagId, name: tagName, archived: z.boolean().default(false), version: z.number().int().positive().optional() });
const saveSelection = tagRecord.extend({ operationId: tagId, version: z.number().int().nonnegative(), valueIds: tagSelection });
const listQuery = z.object({ target: tagTarget, warehouseId: tagRecordId.optional(), search: z.string().trim().max(80).optional() });
const nameKey = (name: string) => name.normalize("NFKC").toLowerCase();

function describeError(error: unknown) {
  if (error instanceof z.ZodError) return { error: error.issues[0].message, status: 400 };
  if (error instanceof Error && !error.name.startsWith("PrismaClient")) {
    return { error: error.message, status: /sign in/i.test(error.message) ? 401 : /access denied|administrato/i.test(error.message) ? 403 : 400 };
  }
  console.error(error);
  return { error: "The reporting request failed. Refresh and try again.", status: 500 };
}

async function read<T>(work: (tx: Prisma.TransactionClient, actor: WarehouseActor) => Promise<T>) {
  try {
    const identity = await warehouseIdentity();
    const data = await prisma.$transaction(async (tx) => work(tx, await resolveWarehouseActor(tx, identity.userId, identity.businessId)),
      { isolationLevel: "RepeatableRead", timeout: 15000 });
    return { data, error: null, status: 200 };
  } catch (error) { return { data: null, ...describeError(error) }; }
}

async function write<T>(admin: boolean, work: (tx: Prisma.TransactionClient, actor: WarehouseActor) => Promise<T>) {
  try {
    const identity = await warehouseIdentity();
    const { businessId, userId } = identity;
    if (!userId || !businessId) throw new Error("Sign in and select a business");
    const data = await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, businessId);
      const actor = await resolveWarehouseActor(tx, userId, businessId);
      if (admin && !actor.isAdmin) throw new Error("Business administrator access is required to manage reporting tags");
      return work(tx, actor);
    }, { timeout: 15000 });
    return { data, error: null };
  } catch (error) { return { data: null, error: describeError(error).error }; }
}

export async function getReportingTagContextAction() {
  return read(async (tx, actor) => {
    const categories = await readTagCategories(tx, actor);
    const targets = tagTarget.options.filter((target) => tagTargetAllowed(actor, target));
    return { categories: categories.filter((category) => category.targets.some((target) => targets.includes(target))),
      warehouses: await tagWarehouses(tx, actor), targets, isAdmin: actor.isAdmin };
  });
}

export async function getInitialTagCategoriesAction(input: z.input<typeof tagTarget>) {
  try {
    const target = tagTarget.parse(input);
    const actor = await currentWarehouseActor();
    if (!tagTargetAllowed(actor, target)) throw new Error("Business administrator access is required for this record type");
    return { data: await readTagCategories(prisma, actor, target), error: null };
  } catch (error) { return { data: null, error: describeError(error).error }; }
}

export async function createReportingTagCategoryAction(input: z.input<typeof createCategory>) {
  return write(true, async (tx, actor) => {
    const { id, name, multiple, targets } = createCategory.parse(input);
    const key = { id, businessId: actor.businessId };
    const previous = await tx.reportingTagCategory.findFirst({ where: key });
    if (previous) {
      if (previous.name !== name || previous.multiple !== multiple || JSON.stringify(previous.targets) !== JSON.stringify(targets)) {
        throw new Error("This category request was already used with different details");
      }
      return { id, applied: false };
    }
    if (await tx.reportingTagCategory.count({ where: { businessId: actor.businessId, nameKey: nameKey(name) } })) throw new Error("A category with that name already exists");
    await tx.reportingTagCategory.create({ data: { ...key, name, nameKey: nameKey(name), multiple, targets } });
    return { id, applied: true };
  });
}

export async function editReportingTagCategoryAction(input: z.input<typeof editCategory>) {
  return write(true, async (tx, actor) => {
    const { id, name, required, version } = editCategory.parse(input);
    const where = { id, businessId: actor.businessId };
    const current = await tx.reportingTagCategory.findFirst({ where });
    if (!current) throw new Error("Tag category not found in this business");
    if (current.name === name && current.required === required) return { id, applied: false };
    if (current.version !== version) throw new Error("The tag category changed. Refresh before updating it.");
    if (await tx.reportingTagCategory.count({ where: { businessId: actor.businessId, nameKey: nameKey(name), id: { not: id } } })) throw new Error("A category with that name already exists");
    if (required && !await tx.reportingTagValue.count({ where: { categoryId: id, businessId: actor.businessId, archivedAt: null } })) {
      throw new Error("Add an active value before making this category required");
    }
    await tx.reportingTagCategory.update({ where, data: { name, nameKey: nameKey(name), required, version: { increment: 1 } } });
    return { id, applied: true };
  });
}

export async function saveReportingTagValueAction(input: z.input<typeof saveValue>) {
  return write(true, async (tx, actor) => {
    const { id, categoryId, version, name, archived } = saveValue.parse(input);
    const { businessId } = actor;
    const category = await tx.reportingTagCategory.findFirst({ where: { id: categoryId, businessId } });
    if (!category) throw new Error("Tag category not found in this business");
    const scope = { businessId, categoryId };
    const where = { id, ...scope };
    const current = await tx.reportingTagValue.findFirst({ where });
    if (current?.name === name && !!current.archivedAt === archived) return { id, applied: false };
    if (current?.version !== version) throw new Error("The tag value changed or is no longer available. Refresh before updating it.");
    if (await tx.reportingTagValue.count({ where: { ...scope, nameKey: nameKey(name), id: { not: id } } })) throw new Error("That value name is already in this category");
    if (archived && current && !current.archivedAt && category.required && !await tx.reportingTagValue.count({
      where: { ...scope, archivedAt: null, id: { not: id } },
    })) throw new Error("A required category needs at least one active value");
    if (!current && archived) throw new Error("Add the value before archiving it");
    const data = { name, nameKey: nameKey(name), archivedAt: archived ? current?.archivedAt ?? new Date() : null };
    if (current) await tx.reportingTagValue.update({ where, data: { ...data, version: { increment: 1 } } });
    else await tx.reportingTagValue.create({ data: { ...where, ...data } });
    return { id, applied: true };
  });
}

export async function listReportingTagRecordsAction(input: z.input<typeof listQuery>) {
  return read(async (tx, actor) => {
    const { target, warehouseId, search } = listQuery.parse(input);
    const rows = await listTagSources(tx, actor, target, { warehouseId, search, take: 100 });
    return rows.map(({ id, label }) => ({ id, label }));
  });
}

export async function getReportingTagRecordAction(input: z.input<typeof tagRecord>) {
  return read(async (tx, actor) => {
    const { target, recordId } = tagRecord.parse(input);
    const record = await requireTagSource(tx, actor, target, recordId);
    const set = await tx.reportingTagSet.findUnique({ where: { businessId_target_recordId: { businessId: actor.businessId, target, recordId } },
      include: { revisions: { orderBy: { version: "desc" }, take: 15, select: { version: true, createdAt: true, selections: true } } } });
    const permission = target === "PURCHASE" || target === "REPLENISHMENT_ORDER" ? "canReceive" : "canPack";
    const canEdit = actor.isAdmin || !!record.warehouseId && !!await tx.warehouse.count({
      where: { ...warehouseScope(actor, permission), id: record.warehouseId },
    });
    return { label: record.label, creditRecorded: record.creditRecorded, version: set?.version ?? 0, canEdit,
      selections: recordedTags.parse(set?.selections ?? []), history: set?.revisions.map((row) => ({ ...row, selections: recordedTags.parse(row.selections) })) ?? [] };
  });
}

export async function saveReportingTagRecordAction(input: z.input<typeof saveSelection>) {
  return write(false, async (tx, actor) => {
    const data = saveSelection.parse(input);
    const record = await requireTagSource(tx, actor, data.target, data.recordId, true);
    if (data.target === "CREDIT" && !record.creditRecorded) await recordReportingCredit(tx, actor, data.recordId);
    return saveTagSelections(tx, actor, data);
  });
}

export async function getTaggedReportAction(input: TaggedReportInput) {
  return read((tx, actor) => readTaggedReport(tx, actor, input));
}
