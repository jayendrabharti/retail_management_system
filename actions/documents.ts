"use server";

import { z } from "zod";
import { createHash } from "node:crypto";
import prisma from "@/prisma/client";
import { currentWarehouseActor, warehouseIdentity } from "@/lib/current-warehouse-access";
import { documentId, listDocumentSources, readDocumentSource, requireDocumentAdmin, resolveDocumentTemplate, sourceInput } from "@/lib/document-data";
import { documentKind, documentNumber, physicalColumns, templateSettings, templateSnapshot, type DocumentSnapshot } from "@/lib/document-layout";
import { lockBusinessStock, requireWarehouse, resolveWarehouseActor, warehouseScope } from "@/lib/warehouse-access";
import type { Prisma } from "@prisma/client";
import { saveInitialTags } from "@/lib/reporting-tag-store";
import { tagSelection } from "@/lib/reporting-tags";

const saveTemplate = z.object({ kind: documentKind, id: z.string().uuid(), version: z.number().int().positive().optional(),
  name: z.string().trim().min(1, "Enter a template name").max(80), settings: templateSettings });
const chooseDefault = z.object({ kind: documentKind, templateId: documentId });
const issueInput = sourceInput.extend({ operationId: z.string().uuid(), templateId: documentId.nullable(),
  tagValueIds: tagSelection.optional(),
  sourceVersion: z.string().regex(/^[a-f0-9]{64}$/),
  templateVersion: z.number().int().positive(), replacesId: documentId.optional(), reason: z.string().trim().min(3).max(300).optional(),
}).refine(({ replacesId, reason }) => !!replacesId === !!reason, "A correction requires a document and a reason");

const sourceVersion = (document: DocumentSnapshot, customerPartyId?: string) => createHash("sha256")
  .update(JSON.stringify(document)).update(customerPartyId && document.kind === "INVOICE" ? "\0" + customerPartyId : "").digest("hex");

function errorMessage(error: unknown) {
  if (error instanceof z.ZodError) return error.issues[0].message;
  if (error instanceof Error && !error.name.startsWith("PrismaClient")) return error.message;
  console.error(error);
  return "The document request could not be completed. Try again.";
}

async function write<T>(work: (tx: Prisma.TransactionClient, actor: Awaited<ReturnType<typeof currentWarehouseActor>>) => Promise<T>) {
  try {
    const identity = await warehouseIdentity();
    if (!identity.userId || !identity.businessId) throw new Error("Sign in and select a business");
    const { userId, businessId } = identity;
    const data = await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, businessId);
      const actor = await resolveWarehouseActor(tx, userId, businessId);
      requireDocumentAdmin(actor);
      return work(tx, actor);
    }, { timeout: 15000 });
    return { data, error: null };
  } catch (error) { return { data: null, error: errorMessage(error) }; }
}

export async function getDocumentSetupAction(input: z.input<typeof documentKind>) {
  try {
    const kind = documentKind.parse(input);
    const actor = await currentWarehouseActor();
    requireDocumentAdmin(actor);
    const [templates, defaultTemplate, warehouses] = await Promise.all([
      prisma.documentTemplate.findMany({ where: { businessId: actor.businessId, kind }, orderBy: [{ name: "asc" }, { id: "asc" }] }),
      resolveDocumentTemplate(prisma, actor.businessId, kind),
      prisma.warehouse.findMany({ where: warehouseScope(actor), orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    ]);
    return { data: { templates: templates.map((row) => templateSnapshot.parse(row)), defaultTemplate, warehouses }, error: null };
  } catch (error) { return { data: null, error: errorMessage(error) }; }
}

export async function saveDocumentTemplateAction(input: z.input<typeof saveTemplate>) {
  return write(async (tx, actor) => {
    const { id, kind, version, name, settings } = saveTemplate.parse(input);
    const { businessId } = actor;
    if (kind === "PACKING_SLIP" && settings.columns.some((column) => !physicalColumns.includes(column))) {
      throw new Error("Packing slips support item, SKU, description and quantity columns");
    }
    const current = await tx.documentTemplate.findFirst({ where: { id, businessId, kind } });
    if (version !== undefined && !current) throw new Error("Template not found for this business and document type");
    if (current) {
      const saved = templateSnapshot.parse(current);
      if (saved.name === name && JSON.stringify(saved.settings) === JSON.stringify(settings)) return saved;
      if (current.version !== version) throw new Error("This template changed. Reload before editing it again.");
      const changed = await tx.documentTemplate.update({ where: { id }, data: { name, settings, version: { increment: 1 } } });
      return templateSnapshot.parse(changed);
    }
    const created = await tx.documentTemplate.create({ data: { id, businessId, kind, name, settings } });
    return templateSnapshot.parse(created);
  });
}

export async function setDocumentDefaultAction(input: z.input<typeof chooseDefault>) {
  return write(async (tx, actor) => {
    const { kind, templateId } = chooseDefault.parse(input);
    await resolveDocumentTemplate(tx, actor.businessId, kind, templateId);
    const businessId_kind = { businessId: actor.businessId, kind };
    await tx.documentDefault.upsert({ where: { businessId_kind }, update: { templateId }, create: { ...businessId_kind, templateId } });
    return { templateId };
  });
}

export async function getDocumentSourcesAction(input: { kind: z.input<typeof documentKind>; warehouseId: string }) {
  try {
    const data = z.object({ kind: documentKind, warehouseId: documentId }).parse(input);
    const actor = await currentWarehouseActor();
    requireDocumentAdmin(actor);
    const sources = await listDocumentSources(prisma, actor, data.kind, data.warehouseId);
    const recent = await prisma.issuedDocument.findMany({ where: { ...data, businessId: actor.businessId, warehouse: warehouseScope(actor) },
      select: { id: true, number: true, revision: true, issuedAt: true }, orderBy: { number: "desc" }, take: 100 });
    return { data: { sources, recent: recent.map((row) => ({ ...row, number: documentNumber(data.kind, row.number) })) }, error: null };
  } catch (error) { return { data: null, error: errorMessage(error) }; }
}

export async function getDocumentSourceAction(input: z.input<typeof sourceInput>) {
  try {
    const source = sourceInput.parse(input);
    const actor = await currentWarehouseActor();
    requireDocumentAdmin(actor);
    const data = await prisma.$transaction(async (tx) => {
      const detail = await readDocumentSource(tx, actor, source);
      const { document, issuable } = detail;
      const issued = await tx.issuedDocument.findMany({ where: { ...source, businessId: actor.businessId },
        select: { id: true, number: true, revision: true, issuedAt: true }, orderBy: { revision: "desc" } });
      return { document, issuable, sourceVersion: sourceVersion(document, detail.customerPartyId),
        issued: issued.map((row) => ({ ...row, number: documentNumber(source.kind, row.number) })) };
    }, { isolationLevel: "RepeatableRead" });
    return { data, error: null };
  } catch (error) { return { data: null, error: errorMessage(error) }; }
}

export async function issueDocumentAction(input: z.input<typeof issueInput>) {
  return write(async (tx, actor) => {
    const requested = issueInput.parse(input);
    const { warehouseId, kind, sourceId, sourceType, replacesId, reason, operationId, templateId, templateVersion } = requested;
    if (kind !== "INVOICE" && requested.tagValueIds?.length) throw new Error("These reporting tags apply to invoices");
    const businessId = actor.businessId;
    await requireWarehouse(tx, actor, warehouseId);
    const request = JSON.stringify(requested);
    const previous = await tx.issuedDocument.findUnique({ where: { businessId_operationId: { businessId, operationId } } });
    if (previous) {
      if (previous.request !== request) throw new Error("This operation ID was already used for different document details");
      return { id: previous.id, applied: false };
    }
    const current = await tx.issuedDocument.findFirst({ where: { businessId, kind, sourceId, sourceType, warehouseId }, orderBy: { revision: "desc" } });
    if (!replacesId && current) return { id: current.id, applied: false };
    if (replacesId && current?.id !== replacesId) throw new Error("This document already has a replacement or is outside this source");
    const source = await readDocumentSource(tx, actor, requested);
    const { document, issuable } = source;
    if (!issuable) throw new Error("This source cannot be issued in its current state");
    if (sourceVersion(document, source.customerPartyId) !== requested.sourceVersion) throw new Error("The source changed. Refresh the preview before issuing.");
    const template = templateId ? await resolveDocumentTemplate(tx, businessId, kind, templateId)
      : await resolveDocumentTemplate(tx, businessId, kind);
    if (template.id !== templateId || template.version !== templateVersion) throw new Error("The template changed. Refresh the preview before issuing.");
    const latest = await tx.issuedDocument.findFirst({ where: { businessId, kind }, select: { number: true }, orderBy: { number: "desc" } });
    const { party, ...details } = document;
    const created = await tx.issuedDocument.create({ data: {
      businessId, kind, warehouseId, sourceType, sourceId, number: (latest?.number ?? 0) + 1,
      revision: (current?.revision ?? 0) + 1, issuedBy: actor.actorId, operationId, request, replacesId,
      portalPartyId: kind === "INVOICE" && "customerPartyId" in source ? source.customerPartyId : undefined,
      snapshot: { document: { ...details, ...(party ? { party } : {}) }, template,
        ...(current ? { correction: `Replaces ${documentNumber(kind, current.number)} · ${reason}` } : {}) },
    } });
    if (kind === "INVOICE") await saveInitialTags(tx, actor, "INVOICE", created.id, requested.tagValueIds, operationId);
    return { id: created.id, applied: true };
  });
}
