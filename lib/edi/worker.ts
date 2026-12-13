import "server-only";

import type { EdiMessage, EdiPartner, IntegrationJob, Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { createCommercialOrder } from "@/lib/commercial-order";
import { reconcileCommercialSale } from "@/lib/commercial-money";
import type { JobResult } from "@/lib/integration-worker";
import { lockBusinessStock } from "@/lib/warehouse-access";
import type { FixtureBody, FixtureAck } from "@/lib/edi/contracts";
import { availableRaw, ediDigest, ediOperation, parseFixture, queueEdi, readMapping, sourceSelectionFor, transitionEdi } from "@/lib/edi/exchange";
import { assertEdiLinksScope, buildEdiSource, ediAdministrator, EdiError, ediFixtureEnabled, requirePartnerScope } from "@/lib/edi/sources";

type Tx = Prisma.TransactionClient;
const outcome = (code: string): JobResult => ({ outcome: "success", code });
const failure = (code: string): JobResult => ({ outcome: "fail", code });

async function messageFor(tx: Tx, job: IntegrationJob) {
  const event = await tx.integrationEvent.findUnique({ where: { id_businessId: { id: job.eventId, businessId: job.businessId } },
    select: { type: true, entityId: true } });
  if (event?.type !== "EDI_MESSAGE") return null;
  return tx.ediMessage.findFirst({ where: { id: event.entityId, businessId: job.businessId, partnerId: job.queueId }, include: { partner: true } });
}

// The fixture mailbox commits its receipt atomically. A future transport must provide its own
// authenticated ingress and retry-safe submit implementation before it can be registered.
const transportAdapters = {
  LOCAL_FIXTURE: {
    async send(tx: Tx, message: EdiMessage, partner: EdiPartner, raw: string) {
      const document = parseFixture(raw);
      if (document.controlId !== message.controlId || document.sender !== partner.senderId ||
          document.receiver !== partner.receiverId || ediDigest(raw) !== message.digest) throw new EdiError("ENVELOPE_MISMATCH");
      await tx.ediFixtureReceipt.upsert({
        where: { messageId_businessId: { messageId: message.id, businessId: message.businessId } },
        create: { businessId: message.businessId, messageId: message.id, digest: message.digest },
        update: { transmissions: { increment: 1 } },
      });
    },
  },
};

async function authorizeWork(tx: Tx, message: EdiMessage, partner: EdiPartner) {
  if (!ediFixtureEnabled() || partner.transport !== "LOCAL_FIXTURE") throw new EdiError("TEST_DISABLED");
  const actor = await ediAdministrator(tx, message.operatorAuthId, message.businessId);
  await requirePartnerScope(tx, actor, partner);
  await assertEdiLinksScope(tx, partner, message);
  return actor;
}

async function send(tx: Tx, message: EdiMessage, partner: EdiPartner) {
  if (message.direction !== "OUTBOUND" || message.state !== "QUEUED") return outcome("SKIPPED");
  await authorizeWork(tx, message, partner);
  await transportAdapters.LOCAL_FIXTURE.send(tx, message, partner, availableRaw(message));
  const now = new Date();
  const ackDueAt = new Date(now.getTime() + partner.ackSeconds * 1000);
  const updated = await transitionEdi(tx, message, "AWAITING_ACK", "SENT", { sentAt: now, ackDueAt });
  await queueEdi(tx, partner, updated, "EDI_ACK_DEADLINE", ackDueAt);
  return outcome("SENT");
}

async function acknowledge(tx: Tx, message: EdiMessage, partner: EdiPartner, ack: FixtureAck) {
  const sent = await tx.ediMessage.findUnique({
    where: { partnerId_direction_controlId: { partnerId: partner.id, direction: "OUTBOUND", controlId: ack.originalControlId } },
    include: { receipt: true },
  });
  if (!sent?.sentAt || sent.businessId !== partner.businessId || sent.digest !== ack.originalDigest ||
      sent.receipt?.digest !== ack.originalDigest) throw new EdiError("ACK_REFERENCE");
  await assertEdiLinksScope(tx, partner, sent);
  const accepted = ack.disposition === "ACCEPTED";
  const targetState = accepted ? "ACKNOWLEDGED" : "REJECTED";
  if (sent.acknowledgedAt) {
    if (sent.state !== targetState) throw new EdiError("ACK_CONFLICT");
    await transitionEdi(tx, message, "DUPLICATE", "DUPLICATE", {}, undefined, sent.id);
    return outcome("DUPLICATE");
  }
  await transitionEdi(tx, sent, targetState, targetState, { acknowledgedAt: new Date() }, undefined, message.id);
  await transitionEdi(tx, message, "APPLIED", targetState, {}, undefined, sent.id);
  return outcome(targetState);
}

async function validateOrder(tx: Tx, partner: EdiPartner, message: EdiMessage, body: FixtureBody) {
  const { totals } = body;
  if (!totals || body.shipment || !new Decimal(totals.shipping).isZero() ||
      !new Decimal(totals.rounding ?? 0).isZero()) throw new EdiError("TOTALS");
  const business = await tx.business.findUniqueOrThrow({ where: { id: partner.businessId }, select: { currency: true } });
  if (business.currency !== body.currency) throw new EdiError("TOTALS", "Use the business currency for the inbound order");
  const mapping = new Map((await readMapping(tx, partner, message.processVersion)).map((row) => [row.externalSku, row.productId]));
  const ids = [...new Set(body.lines.map((row) => mapping.get(row.sku)).filter((id): id is string => !!id))];
  const products = new Set((await tx.product.findMany({ where: { id: { in: ids }, businessId: partner.businessId,
    isActive: true, trackInventory: true }, select: { id: true } })).map(({ id }) => id));
  let subtotal = new Decimal(0), discount = new Decimal(0), tax = new Decimal(0);
  const lines = body.lines.map((line) => {
    const productId = mapping.get(line.sku);
    if (!productId || !products.has(productId)) throw new EdiError("UNKNOWN_SKU");
    if (line.unitPrice === undefined || line.subtotal === undefined || line.discount === undefined || line.tax === undefined ||
        !new Decimal(line.unitPrice).mul(line.quantity).eq(line.subtotal) || new Decimal(line.discount).gt(line.subtotal)) {
      throw new EdiError("TOTALS");
    }
    subtotal = subtotal.plus(line.subtotal);
    discount = discount.plus(line.discount);
    tax = tax.plus(line.tax);
    return { productId, quantity: line.quantity, mode: "WAREHOUSE" as const, unitPrice: line.unitPrice, taxRate: "0", discount: "0",
      sourceAmounts: { quantity: line.quantity, subtotal: line.subtotal, discount: line.discount, tax: line.tax } };
  });
  if (!subtotal.eq(totals.subtotal) || !discount.eq(totals.discount) || !tax.eq(totals.tax) ||
      !subtotal.minus(discount).plus(tax).eq(totals.total)) throw new EdiError("TOTALS");
  return lines;
}

function compareSource(input: FixtureBody, expected: FixtureBody) {
  if (input.kind !== expected.kind || input.documentId !== expected.documentId || input.currency !== expected.currency || input.orderReference !== expected.orderReference ||
      input.date !== expected.date || JSON.stringify(input.shipment) !== JSON.stringify(expected.shipment)) return false;
  const compareLines = (body: FixtureBody) => body.lines.map(({ lineId, sku, quantity, unitPrice, subtotal, discount, tax }) =>
    JSON.stringify([lineId, sku, quantity, ...[unitPrice, subtotal, discount, tax].map((value) =>
      value === undefined ? null : new Decimal(value).toFixed(2))])).sort().join("\n");
  if (compareLines(input) !== compareLines(expected) || !!input.totals !== !!expected.totals) return false;
  if (!expected.totals || !input.totals) return true;
  const keys = ["subtotal", "discount", "tax", "shipping", "rounding", "total"] as const;
  return keys.every((key) => new Decimal(expected.totals?.[key] ?? 0).eq(input.totals?.[key] ?? 0));
}

async function importMessage(tx: Tx, message: EdiMessage, partner: EdiPartner) {
  if (message.direction !== "INBOUND" || message.state !== "QUEUED") return outcome("SKIPPED");
  // The same inventory lock is used by orders, transfers and warehouse administration.
  await lockBusinessStock(tx, message.businessId);
  const actor = await authorizeWork(tx, message, partner);
  const envelope = parseFixture(availableRaw(message));
  if (ediDigest(message.raw!) !== message.digest || envelope.sender !== partner.receiverId || envelope.receiver !== partner.senderId ||
      envelope.controlId !== message.controlId || envelope.kind !== message.kind || envelope.documentId !== message.documentRef ||
      (envelope.kind !== "ACK" && envelope.location !== partner.locationCode)) throw new EdiError("ENVELOPE_MISMATCH");
  if (envelope.kind === "ACK") return acknowledge(tx, message, partner, envelope);

  const previous = await tx.ediMessage.findFirst({ where: { businessId: partner.businessId, partnerId: partner.id, direction: "INBOUND",
    kind: envelope.kind, documentRef: envelope.documentId, state: "APPLIED" } });
  if (previous) {
    const conflictingLinks = (["saleId", "purchaseId", "invoiceId", "packageId"] as const)
      .some((key) => message[key] && message[key] !== previous[key]);
    if (previous.contentDigest !== message.contentDigest || conflictingLinks) throw new EdiError("DOCUMENT_CONFLICT");
    await assertEdiLinksScope(tx, partner, previous);
    await transitionEdi(tx, message, "DUPLICATE", "DUPLICATE", { saleId: previous.saleId, purchaseId: previous.purchaseId,
      invoiceId: previous.invoiceId, packageId: previous.packageId }, undefined, previous.id);
    return outcome("DUPLICATE");
  }
  if (envelope.kind === "ORDER") {
    if (sourceSelectionFor(message)) throw new EdiError("ROUTING");
    const lines = await validateOrder(tx, partner, message, envelope);
    const operationId = ediOperation(message.id);
    const { sale } = await createCommercialOrder(tx, { ...actor, warehouseId: partner.warehouseId, operationId }, {
      customerId: partner.customerId, invoiceNumber: "EDI-" + ediDigest(JSON.stringify([partner.id, envelope.documentId])),
      shipTo: null, saleDate: new Date(envelope.date + "T00:00:00Z"), lines,
    });
    await reconcileCommercialSale(tx, sale.id, operationId);
    await transitionEdi(tx, message, "APPLIED", "CREATED", { saleId: sale.id });
    return outcome("CREATED");
  }
  const selection = sourceSelectionFor(message);
  if (!selection) throw new EdiError("SOURCE_REQUIRED");
  // The issued or shipped source may have moved on since SEED sent the snapshot being returned.
  const sent = await tx.ediMessage.findFirst({ where: { businessId: partner.businessId, partnerId: partner.id,
    direction: "OUTBOUND", kind: envelope.kind, documentRef: envelope.documentId, contentDigest: message.contentDigest,
    invoiceId: message.invoiceId, packageId: message.packageId, sentAt: { not: null } },
    orderBy: [{ sentAt: "desc" }, { id: "desc" }],
    select: { id: true, mappingVersion: true, saleId: true, invoiceId: true, packageId: true },
  });
  if (sent) {
    const { id, mappingVersion, ...links } = sent;
    await assertEdiLinksScope(tx, partner, links);
    await transitionEdi(tx, message, "APPLIED", "MATCHED", { ...links, processVersion: mappingVersion }, undefined, id);
    return outcome("MATCHED");
  }
  const { body, links } = await buildEdiSource(tx, actor, partner, await readMapping(tx, partner, message.processVersion), selection);
  if (!compareSource(envelope, body)) throw new EdiError("SOURCE_MISMATCH");
  await transitionEdi(tx, message, "APPLIED", "MATCHED", links);
  return outcome("MATCHED");
}

async function checkDeadline(tx: Tx, message: EdiMessage) {
  if (message.state !== "AWAITING_ACK" || !message.ackDueAt) return outcome("SKIPPED");
  if (message.ackDueAt > new Date()) return { outcome: "retry", code: "DEADLINE_PENDING", retryAfterMs: message.ackDueAt.getTime() - Date.now() } satisfies JobResult;
  await transitionEdi(tx, message, "ACK_TIMEOUT", "ACK_TIMEOUT");
  return outcome("ACK_TIMEOUT");
}

function handler(run: (tx: Tx, message: EdiMessage, partner: EdiPartner) => Promise<JobResult>) {
  return {
    async run(tx: Tx, job: IntegrationJob) {
      const message = await messageFor(tx, job);
      if (!message) return failure("ROUTING");
      await tx.$executeRaw`SAVEPOINT edi_work`;
      try {
        const result = await run(tx, message, message.partner);
        await tx.$executeRaw`RELEASE SAVEPOINT edi_work`;
        return result;
      }
      catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT edi_work`;
        await tx.$executeRaw`RELEASE SAVEPOINT edi_work`;
        if (!(error instanceof EdiError)) return { outcome: "retry", code: "WORK_RETRY" } satisfies JobResult;
        await transitionEdi(tx, message, "EXCEPTION", error.code);
        return failure(error.code);
      }
    },
    async onFinalFailure(tx: Tx, job: IntegrationJob) {
      const message = await messageFor(tx, job);
      if (message?.state === "QUEUED") await transitionEdi(tx, message, "EXCEPTION", "WORK_FAILED");
    },
  };
}

export const ediHandlers = {
  EDI_SEND: handler(send),
  EDI_IMPORT: handler(importMessage),
  EDI_ACK_DEADLINE: handler(checkDeadline),
};
