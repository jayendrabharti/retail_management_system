import "server-only";

import { createHash } from "node:crypto";
import type { EdiMessage, EdiPartner, EdiState, Prisma } from "@prisma/client";
import type { EdiJobKind, FixtureBody, FixtureEnvelope, SourceSelection } from "@/lib/edi/contracts";
import { fixtureEnvelope, mappingSnapshot, rawLimit } from "@/lib/edi/contracts";
import { EdiError } from "@/lib/edi/sources";

type Tx = Prisma.TransactionClient;
export const ediDigest = (text: string) => createHash("sha256").update(text).digest("hex");
export const ediOperation = (id: string) => "edi:" + id;

export function parseFixture(raw: string) {
  if (Buffer.byteLength(raw, "utf8") > rawLimit || raw.includes("\0")) throw new EdiError("INVALID_FORMAT");
  try { return fixtureEnvelope.parse(JSON.parse(raw)); }
  catch { throw new EdiError("INVALID_FORMAT"); }
}

export function contentDigest(envelope: FixtureEnvelope) {
  if (envelope.kind === "ACK") return ediDigest(JSON.stringify(envelope));
  const { format, sender, receiver, controlId, ...body } = envelope;
  return ediDigest(JSON.stringify({ ...body, lines: [...body.lines].sort((a, b) => a.lineId.localeCompare(b.lineId)) }));
}

export function fixtureSummary(body: FixtureBody) {
  return { date: body.date, ...(body.currency ? { currency: body.currency } : {}),
    ...(body.orderReference ? { orderReference: body.orderReference } : {}),
    ...(body.shipment ? { shipment: body.shipment } : {}),
    ...(body.totals ? { totals: body.totals } : {}),
    lines: body.lines.map(({ lineId, sku, quantity }) => ({ lineId, sku, quantity })) };
}

export function legacyStatusReference(body: FixtureBody) {
  if (body.kind === "STATUS" && body.shipment?.status === "DELIVERED" && body.documentId.endsWith("-STATUS-DELIVERED")) {
    return body.documentId.slice(0, -"-DELIVERED".length);
  }
}

export function availableRaw(message: EdiMessage) {
  if (message.raw === null || message.rawExpiresAt <= new Date()) throw new EdiError("RAW_EXPIRED");
  return message.raw;
}

export function sourceSelectionFor(message: EdiMessage): SourceSelection | undefined {
  if (message.invoiceId) return { source: "INVOICE", sourceId: message.invoiceId };
  if (message.packageId) return { source: message.kind === "STATUS" ? "STATUS" : "SHIPMENT", sourceId: message.packageId };
  if (message.purchaseId) return { source: "PURCHASE", sourceId: message.purchaseId };
  if (message.saleId) return { source: "SALE", sourceId: message.saleId };
}

export async function readMapping(tx: Tx, partner: EdiPartner, version = partner.mappingVersion) {
  const row = await tx.ediMapping.findUniqueOrThrow({
    where: { partnerId_businessId_version: { partnerId: partner.id, businessId: partner.businessId, version } },
  });
  return mappingSnapshot.parse(row.items);
}

export async function recordEdi(tx: Tx, message: EdiMessage, code: string, actorAuthId?: string, relatedId?: string) {
  await tx.ediHistory.create({ data: { messageId: message.id, businessId: message.businessId, version: message.processVersion, code, actorAuthId, relatedId } });
}

export async function transitionEdi(tx: Tx, message: EdiMessage, state: EdiState, code: string,
  changes: Prisma.EdiMessageUncheckedUpdateInput = {}, authId?: string, relatedId?: string) {
  const next = await tx.ediMessage.update({ where: { id_businessId: { id: message.id, businessId: message.businessId } },
    data: { ...changes, state, code } });
  await recordEdi(tx, next, code, authId, relatedId);
  return next;
}

export async function queueEdi(tx: Tx, partner: EdiPartner, message: EdiMessage, kind: EdiJobKind, nextRunAt = new Date()) {
  const { businessId } = partner;
  const event = await tx.integrationEvent.upsert({
    where: { businessId_type_operationId: { businessId, type: "EDI_MESSAGE", operationId: ediOperation(message.id) } },
    create: { businessId, type: "EDI_MESSAGE", operationId: ediOperation(message.id), warehouseId: partner.warehouseId,
      entityId: message.id, orderId: message.id },
    update: {},
  });
  await tx.integrationJob.upsert({
    where: { queueId_eventId_kind: { queueId: partner.id, eventId: event.id, kind } },
    create: { businessId, queueId: partner.id, eventId: event.id, kind, nextRunAt },
    update: { status: "READY", cycle: { increment: 1 }, attemptsUsed: 0, resultCode: null,
      leaseToken: null, leaseUntil: null, nextRunAt },
  });
}
