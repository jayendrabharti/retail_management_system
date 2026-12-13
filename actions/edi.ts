"use server";

import { randomUUID } from "node:crypto";
import { Prisma, type EdiPartner } from "@prisma/client";
import { z } from "zod";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { lockIntegrationQueue } from "@/lib/integration-worker";
import {
  ediCode, entityId, exceptionStates, fixtureEnvelope, fixtureFormat, fixtureIdentity, mappingInput, needsCorrectedFixture,
  rawLimit, rawRetentionMs, sourceSelection, type SourceSelection,
} from "@/lib/edi/contracts";
import {
  availableRaw, contentDigest, ediDigest, ediOperation, fixtureSummary, legacyStatusReference, queueEdi,
  readMapping, recordEdi, sourceSelectionFor, transitionEdi,
} from "@/lib/edi/exchange";
import { assertEdiLinksScope, buildEdiSource, ediAdministrator, EdiError, ediFixtureEnabled, listEdiSources, requirePartnerScope } from "@/lib/edi/sources";

type Tx = Prisma.TransactionClient;
const business = z.object({ businessId: entityId });
const scope = business.extend({ partnerId: z.string().uuid() });
const messageScope = scope.extend({ messageId: z.string().uuid() });
const createPartner = business.extend({
  name: z.string().trim().min(1).max(80), senderId: ediCode, receiverId: ediCode, locationCode: ediCode,
  warehouseId: entityId, customerId: entityId, vendorId: entityId.optional(), ackSeconds: z.number().int().min(5).max(86_400),
}).refine((data) => data.senderId !== data.receiverId, "Use different sender and receiver identifiers");
const saveMapping = scope.extend({ expectedVersion: z.number().int().positive(), items: mappingInput });
const inbound = scope.extend({ raw: z.string().min(1).max(rawLimit), selected: sourceSelection.optional() });
const outbound = scope.merge(sourceSelection).extend({ requestId: z.string().uuid() });
const replay = messageScope.extend({ useLatestMapping: z.boolean().default(false), selected: sourceSelection.optional() });
const ack = messageScope.extend({ disposition: z.enum(["ACCEPTED", "REJECTED"]) });

async function reply<T>(work: () => Promise<T>) {
  try { return { data: await work(), error: null }; }
  catch (error) {
    if (error instanceof EdiError) return { data: null, error: error.message };
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      return { data: null, error: [issue.path.join("."), issue.message].filter(Boolean).join(" · ") };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { data: null, error: "This identifier already exists for the business. Refresh and use the existing record." };
    }
    return { data: null, error: "The EDI request could not be completed. Refresh and try again." };
  }
}

async function signedIn(businessId: string) {
  const identity = await warehouseIdentity();
  if (!identity.userId || identity.businessId !== businessId) throw new EdiError("ACCESS_CHANGED");
  return identity.userId;
}

async function partnerFor(tx: Tx, data: z.infer<typeof scope>) {
  const partner = await tx.ediPartner.findUnique({ where: { id_businessId: { id: data.partnerId, businessId: data.businessId } },
    include: { queue: { select: { paused: true } } } });
  if (!partner) throw new EdiError("ROUTING");
  return partner;
}

async function withPartner<T>(data: z.infer<typeof scope>, work: (
  tx: Tx, actor: Awaited<ReturnType<typeof ediAdministrator>>, authId: string, partner: Awaited<ReturnType<typeof partnerFor>>,
) => Promise<T>, requireEnabled = true) {
  const authId = await signedIn(data.businessId);
  return prisma.$transaction(async (tx) => {
    const actor = await ediAdministrator(tx, authId, data.businessId);
    await lockIntegrationQueue(tx, data.businessId, data.partnerId);
    const partner = await partnerFor(tx, data);
    if (requireEnabled) {
      if (!ediFixtureEnabled()) throw new EdiError("TEST_DISABLED");
      await requirePartnerScope(tx, actor, partner);
    }
    return work(tx, actor, authId, partner);
  }, { timeout: 18_000 });
}

function linksFor(selection?: SourceSelection) {
  if (!selection) return {};
  switch (selection.source) {
    case "SALE": return { saleId: selection.sourceId };
    case "PURCHASE": return { purchaseId: selection.sourceId };
    case "INVOICE": return { invoiceId: selection.sourceId };
    default: return { packageId: selection.sourceId };
  }
}

export async function getEdiWorkspaceAction(input: z.input<typeof business> & { partnerId?: string; before?: string; exceptionsOnly?: boolean }) {
  return reply(async () => {
    const data = business.extend({ partnerId: z.string().uuid().optional(), before: z.string().uuid().optional(),
      exceptionsOnly: z.boolean().optional() }).parse(input);
    const authId = await signedIn(data.businessId);
    const actor = await ediAdministrator(prisma, authId, data.businessId);
    const businessId = actor.businessId;
    const [partners, warehouses, parties, products] = await Promise.all([
      prisma.ediPartner.findMany({ where: { businessId }, include: { queue: { select: { paused: true } } }, orderBy: { name: "asc" } }),
      prisma.warehouse.findMany({ where: { businessId }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } }),
      prisma.party.findMany({ where: { businessId, isActive: true }, select: { id: true, name: true, type: true }, orderBy: { name: "asc" } }),
      prisma.product.findMany({ where: { businessId, isActive: true, trackInventory: true }, select: { id: true, name: true, sku: true }, orderBy: { sku: "asc" } }),
    ]);
    const partner = partners.find(({ id }) => id === data.partnerId);
    if (data.partnerId && !partner) throw new EdiError("ROUTING");
    if (partner) await requirePartnerScope(prisma, actor, partner, false);
    const partnerFilter = { businessId, partnerId: partner?.id };
    const filter = { ...partnerFilter, ...(data.exceptionsOnly ? { state: { in: [...exceptionStates] } } : {}) };
    const item = data.before && partner ? await prisma.ediMessage.findFirst({ where: { ...partnerFilter, id: data.before }, select: { id: true } }) : null;
    if (data.before && !item) throw new EdiError("ROUTING");
    const messages = !partner ? [] : await prisma.ediMessage.findMany({ where: filter, take: 31,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...(item ? { cursor: { id: item.id }, skip: 1 } : {}),
      select: { id: true, direction: true, kind: true, controlId: true, documentRef: true, state: true, code: true,
        mappingVersion: true, processVersion: true, createdAt: true, ackDueAt: true,
        saleId: true, purchaseId: true, invoiceId: true, packageId: true },
    });
    const visible = partner ? await Promise.all(messages.slice(0, 30).map(async (message) => {
      const { saleId, purchaseId, invoiceId, packageId, ...summary } = message;
      try {
        await assertEdiLinksScope(prisma, partner, { saleId, purchaseId, invoiceId, packageId });
        return summary;
      } catch (error) {
        if (error instanceof EdiError && error.code === "ROUTING") return null;
        throw error;
      }
    })) : [];
    return { enabled: ediFixtureEnabled(), partners, warehouses, parties, products,
      mapping: partner ? await readMapping(prisma, partner) : [], messages: visible.filter((row) => row !== null),
      next: messages.length > 30 ? messages[29].id : null,
      sources: partner ? await listEdiSources(prisma, partner) : [],
    };
  });
}

export async function createEdiPartnerAction(input: z.input<typeof createPartner>) {
  return reply(async () => {
    const data = createPartner.parse(input);
    if (!ediFixtureEnabled()) throw new EdiError("TEST_DISABLED");
    const authId = await signedIn(data.businessId);
    return prisma.$transaction(async (tx) => {
      const actor = await ediAdministrator(tx, authId, data.businessId);
      const queue = await tx.integrationQueue.create({ data: { businessId: actor.businessId, paused: true } });
      const partner = await tx.ediPartner.create({ data: { ...data, id: queue.id } });
      await requirePartnerScope(tx, actor, partner);
      await tx.ediMapping.create({ data: { businessId: actor.businessId, partnerId: partner.id, version: 1, items: [], createdBy: authId } });
      return { id: partner.id };
    });
  });
}

export async function setEdiPartnerPausedAction(input: z.input<typeof scope> & { paused: boolean }) {
  return reply(async () => {
    const data = scope.extend({ paused: z.boolean() }).parse(input);
    return withPartner(data, async (tx, actor, _, partner) => {
      if (!data.paused) await requirePartnerScope(tx, actor, partner);
      await tx.integrationQueue.update({ where: { id_businessId: { id: partner.id, businessId: actor.businessId } }, data: { paused: data.paused } });
      return { paused: data.paused };
    }, !data.paused);
  });
}

export async function saveEdiMappingAction(input: z.input<typeof saveMapping>) {
  return reply(async () => {
    const data = saveMapping.parse(input);
    return withPartner(data, async (tx, actor, authId, partner) => {
      if (partner.mappingVersion !== data.expectedVersion) throw new EdiError("ROUTING", "The mapping changed. Reload before saving another version.");
      const ids = data.items.map(({ productId }) => productId);
      if (new Set(ids).size !== ids.length || new Set(data.items.map(({ externalSku }) => externalSku)).size !== ids.length) {
        throw new EdiError("UNKNOWN_SKU", "A mapping version must pair each external SKU with a different SEED product");
      }
      const products = new Map((await tx.product.findMany({ where: { businessId: actor.businessId, id: { in: ids }, trackInventory: true, isActive: true },
        select: { id: true, sku: true } })).map(({ id, sku }) => [id, sku]));
      if (products.size !== ids.length) throw new EdiError("UNKNOWN_SKU");
      const items = data.items.map((row) => ({ ...row, localSku: products.get(row.productId)! }));
      const version = partner.mappingVersion + 1;
      await tx.ediMapping.create({ data: { partnerId: partner.id, businessId: partner.businessId, version, items, createdBy: authId } });
      await tx.ediPartner.update({ where: { id_businessId: { id: partner.id, businessId: partner.businessId } }, data: { mappingVersion: version } });
      return { version };
    });
  });
}

export async function previewEdiOutboundAction(input: z.input<typeof outbound>) {
  return reply(async () => {
    const data = outbound.parse(input);
    return withPartner(data, async (tx, actor, authId, partner) => {
      const controlId = "SEED-" + data.requestId;
      const previous = await tx.ediMessage.findUnique({ where: { partnerId_direction_controlId: { partnerId: partner.id, direction: "OUTBOUND", controlId } } });
      if (previous) {
        const source = sourceSelectionFor(previous);
        if (source?.source !== data.source || source.sourceId !== data.sourceId) throw new EdiError("CONTROL_CONFLICT");
        await assertEdiLinksScope(tx, partner, previous);
        return { id: previous.id, state: previous.state };
      }
      const { body, links } = await buildEdiSource(tx, actor, partner, await readMapping(tx, partner), data);
      const envelope = fixtureEnvelope.parse({ ...body, format: fixtureFormat, controlId, sender: partner.senderId, receiver: partner.receiverId });
      const snapshotDigest = contentDigest(envelope);
      const legacyRef = legacyStatusReference(body);
      const matching = await tx.ediMessage.findFirst({ where: { businessId: partner.businessId, partnerId: partner.id,
        direction: "OUTBOUND", kind: body.kind, OR: [
          { documentRef: body.documentId, contentDigest: snapshotDigest },
          ...(legacyRef ? [{ documentRef: legacyRef, contentDigest: contentDigest({ ...envelope, documentId: legacyRef }) }] : []),
        ] },
        orderBy: { createdAt: "desc" }, select: { id: true, state: true, rawExpiresAt: true } });
      if (matching && (matching.state !== "DRAFT" || matching.rawExpiresAt > new Date())) return { id: matching.id, state: matching.state };
      const raw = JSON.stringify(envelope, null, 2);
      if (Buffer.byteLength(raw) > rawLimit) throw new EdiError("INVALID_FORMAT", "The fixture document exceeds the 48 KB limit");
      const message = await tx.ediMessage.create({ data: { ...links, businessId: partner.businessId, partnerId: partner.id,
        controlId, mappingVersion: partner.mappingVersion, processVersion: partner.mappingVersion, direction: "OUTBOUND", state: "DRAFT",
        kind: body.kind, documentRef: body.documentId, code: "PREVIEWED", digest: ediDigest(raw), contentDigest: snapshotDigest, raw,
        summary: fixtureSummary(body), rawExpiresAt: new Date(Date.now() + rawRetentionMs), operatorAuthId: authId } });
      await recordEdi(tx, message, "PREVIEWED", authId);
      return { id: message.id, state: message.state };
    });
  });
}

const readMessage = (tx: Tx, data: z.infer<typeof messageScope>) => tx.ediMessage.findFirst({
  where: { id: data.messageId, businessId: data.businessId, partnerId: data.partnerId },
});

export async function approveEdiOutboundAction(input: z.input<typeof messageScope>) {
  return reply(async () => {
    const data = messageScope.parse(input);
    return withPartner(data, async (tx, actor, authId, partner) => {
      const message = await readMessage(tx, data);
      if (!message || message.direction !== "OUTBOUND") throw new EdiError("ROUTING");
      await assertEdiLinksScope(tx, partner, message);
      if (message.state !== "DRAFT") return { state: message.state };
      const selected = sourceSelectionFor(message);
      if (!selected) throw new EdiError("ROUTING");
      availableRaw(message);
      const { body } = await buildEdiSource(tx, actor, partner, await readMapping(tx, partner, message.mappingVersion), selected);
      const documentId = legacyStatusReference(body) === message.documentRef ? message.documentRef : body.documentId;
      if (contentDigest(fixtureEnvelope.parse({ ...body, documentId, format: fixtureFormat, controlId: message.controlId, sender: partner.senderId,
        receiver: partner.receiverId })) !== message.contentDigest) {
        throw new EdiError("SOURCE_MISMATCH", "The source changed after this preview. Create another preview before approving.");
      }
      const updated = await transitionEdi(tx, message, "QUEUED", "APPROVED", { approvedAt: new Date(), operatorAuthId: authId }, authId);
      await queueEdi(tx, partner, updated, "EDI_SEND");
      return { state: updated.state };
    });
  });
}

async function stageInbound(tx: Tx, partner: EdiPartner, authId: string, raw: string, selected?: SourceSelection) {
  if (Buffer.byteLength(raw) > rawLimit || raw.includes("\0")) throw new EdiError("INVALID_FORMAT", "Upload UTF-8 fixture text of at most 48 KB");
  const digest = ediDigest(raw);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { /* Keep invalid JSON in the exception history. */ }
  const envelope = fixtureEnvelope.safeParse(parsed).data;
  const header = fixtureIdentity.safeParse(parsed).data;
  const identity = envelope ?? (header?.sender === partner.receiverId && header.receiver === partner.senderId ? header : undefined);
  const controlId = identity?.controlId ?? "INVALID-" + digest;
  const existing = await tx.ediMessage.findUnique({ where: { partnerId_direction_controlId: { partnerId: partner.id, direction: "INBOUND", controlId } } });
  const links = linksFor(selected);
  await assertEdiLinksScope(tx, partner, links);
  if (existing) {
    const source = sourceSelectionFor(existing);
    if (existing.digest !== digest || (selected && (source?.sourceId !== selected.sourceId || source.source !== selected.source))) {
      throw new EdiError("CONTROL_CONFLICT");
    }
    return existing;
  }
  if (selected && selected.source !== identity?.kind) throw new EdiError("SOURCE_MISMATCH", "Choose the same document type as the selected fixture source");
  const message = await tx.ediMessage.create({ data: { ...links, businessId: partner.businessId, partnerId: partner.id,
    controlId, kind: identity?.kind ?? "INVALID", documentRef: identity?.documentId ?? controlId, mappingVersion: partner.mappingVersion,
    processVersion: partner.mappingVersion, direction: "INBOUND", state: "QUEUED", code: "RECEIVED", digest,
    ...(envelope ? { contentDigest: contentDigest(envelope) } : {}),
    ...(envelope ? { summary: envelope.kind === "ACK"
      ? { originalControlId: envelope.originalControlId, originalDigest: envelope.originalDigest, disposition: envelope.disposition }
      : fixtureSummary(envelope) } : {}),
    raw, rawExpiresAt: new Date(Date.now() + rawRetentionMs), operatorAuthId: authId } });
  await recordEdi(tx, message, "RECEIVED", authId);
  await queueEdi(tx, partner, message, "EDI_IMPORT");
  return message;
}

export async function importEdiFixtureAction(input: z.input<typeof inbound>) {
  return reply(async () => {
    const data = inbound.parse(input);
    return withPartner(data, async (tx, _, authId, partner) => {
      const { id, state } = await stageInbound(tx, partner, authId, data.raw, data.selected);
      return { id, state };
    });
  });
}

export async function createFixtureAckAction(input: z.input<typeof ack>) {
  return reply(async () => {
    const data = ack.parse(input);
    return withPartner(data, async (tx, _, authId, partner) => {
      const message = await readMessage(tx, data);
      if (!message?.sentAt || message.direction !== "OUTBOUND") throw new EdiError("ACK_REFERENCE");
      await assertEdiLinksScope(tx, partner, message);
      const controlId = "ACK-" + ediDigest(message.id + ":" + data.disposition);
      const raw = JSON.stringify({ format: fixtureFormat, kind: "ACK", sender: partner.receiverId, receiver: partner.senderId,
        controlId, documentId: controlId, originalControlId: message.controlId, originalDigest: message.digest, disposition: data.disposition }, null, 2);
      if (!["AWAITING_ACK", "ACK_TIMEOUT"].includes(message.state)) {
        const existing = await tx.ediMessage.findFirst({ where: { businessId: partner.businessId, partnerId: partner.id,
          direction: "INBOUND", controlId, digest: ediDigest(raw) }, select: { id: true, state: true } });
        if (existing) return existing;
        throw new EdiError("ACK_REFERENCE");
      }
      const inbound = await stageInbound(tx, partner, authId, raw);
      return { id: inbound.id, state: inbound.state };
    });
  });
}

export async function replayEdiMessageAction(input: z.input<typeof replay>) {
  return reply(async () => {
    const data = replay.parse(input);
    return withPartner(data, async (tx, _, authId, partner) => {
      const row = await readMessage(tx, data);
      if (!row) throw new EdiError("ROUTING");
      if (!["ACK_TIMEOUT", "EXCEPTION"].includes(row.state)) return { state: row.state };
      availableRaw(row);
      if (data.selected && (row.direction !== "INBOUND" || row.kind !== data.selected.source)) throw new EdiError("SOURCE_MISMATCH");
      if (needsCorrectedFixture(row.code)) {
        throw new EdiError(row.code!, "Request corrected fixture content with a fresh control ID.");
      }
      await assertEdiLinksScope(tx, partner, data.selected ? linksFor(data.selected) : row);
      const updated = await transitionEdi(tx, row, "QUEUED", "REPLAY_QUEUED", {
        ...linksFor(data.selected),
        ackDueAt: null, operatorAuthId: authId,
        processVersion: data.useLatestMapping && row.direction === "INBOUND" ? partner.mappingVersion : row.processVersion,
      }, authId);
      await queueEdi(tx, partner, updated, row.direction === "OUTBOUND" ? "EDI_SEND" : "EDI_IMPORT");
      return { state: updated.state };
    });
  });
}

export async function getEdiMessageAction(input: z.input<typeof messageScope>) {
  return reply(async () => {
    const data = messageScope.parse(input);
    const authId = await signedIn(data.businessId);
    const actor = await ediAdministrator(prisma, authId, data.businessId);
    const row = await prisma.ediMessage.findFirst({ where: { id: data.messageId, businessId: data.businessId, partnerId: data.partnerId },
      select: { id: true, direction: true, kind: true, state: true, code: true, controlId: true, documentRef: true,
        mappingVersion: true, processVersion: true, summary: true, digest: true, rawExpiresAt: true,
        saleId: true, purchaseId: true, invoiceId: true, packageId: true, approvedAt: true, sentAt: true, ackDueAt: true, acknowledgedAt: true,
        receipt: { select: { receivedAt: true, transmissions: true } }, partner: true,
        history: { orderBy: { occurredAt: "desc" }, take: 100, select: { id: true, version: true, code: true, occurredAt: true, relatedId: true } },
      } });
    if (!row) throw new EdiError("ROUTING");
    await requirePartnerScope(prisma, actor, row.partner, false);
    await assertEdiLinksScope(prisma, row.partner, row);
    const jobs = await prisma.integrationJob.findMany({ where: { businessId: data.businessId, queueId: data.partnerId,
      event: { type: "EDI_MESSAGE", operationId: ediOperation(data.messageId) } },
      select: { id: true, kind: true, status: true, resultCode: true, nextRunAt: true,
        attempts: { orderBy: { startedAt: "desc" }, take: 50, select: { id: true, cycle: true, startedAt: true, status: true, code: true } } },
    });
    const { partner: _partner, ...detail } = row;
    return { ...detail, jobs };
  });
}
