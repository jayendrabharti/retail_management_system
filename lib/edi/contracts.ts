import { z } from "zod";
import { moneyValue } from "@/lib/channels/contracts";

export const entityId = z.string().trim().min(1).max(160);
export const ediCode = z.string().trim().max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, "Use letters, digits, dots, underscores, colons, slashes or hyphens");
export const fixtureFormat = "SEED-EDI-FIXTURE/1";
export const rawLimit = 48_000;
export const rawRetentionMs = 7 * 24 * 60 * 60 * 1000;
export const sourceKind = z.enum(["SALE", "PURCHASE", "INVOICE", "SHIPMENT", "STATUS"]);
export type SourceKind = z.infer<typeof sourceKind>;
export const sourceSelection = z.object({ source: sourceKind, sourceId: entityId });
export const mappingInput = z.array(z.object({ externalSku: ediCode, productId: entityId }).strict()).max(250);
export const mappingSnapshot = z.array(mappingInput.element.extend({ localSku: z.string().min(1).max(160) })).max(250);
export type Mapping = z.infer<typeof mappingSnapshot>;

const quantity = z.number().int().min(1).max(1_000_000);
export const documentLine = z.object({
  lineId: ediCode, sku: ediCode, quantity, unitPrice: moneyValue.optional(),
  subtotal: moneyValue.optional(), discount: moneyValue.optional(), tax: moneyValue.optional(),
}).strict();
const amountFields = z.object({ subtotal: moneyValue, discount: moneyValue, tax: moneyValue });
const shipment = z.object({
  status: z.enum(["SHIPPED", "DELIVERED"]),
  date: z.string().date(),
  carrier: z.string().trim().min(1).max(100),
  tracking: z.string().trim().min(1).max(120),
}).strict();
const common = {
  format: z.literal(fixtureFormat), controlId: ediCode, sender: ediCode, receiver: ediCode,
};
export const fixtureBody = z.object({
  kind: z.enum(["ORDER", "INVOICE", "SHIPMENT", "STATUS"]),
  documentId: ediCode, location: ediCode, orderReference: ediCode.optional(),
  date: z.string().date(), currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  totals: amountFields.extend({ shipping: moneyValue, rounding: z.string().regex(/^-?\d{1,8}(\.\d{1,2})?$/).optional(), total: moneyValue }).strict().optional(),
  lines: z.array(documentLine).min(1).max(100).refine(
    (lines) => new Set(lines.map((line) => line.lineId)).size === lines.length, "Line identifiers must be unique",
  ),
  shipment: shipment.optional(),
}).strict();
export const fixtureAck = z.object({
  kind: z.literal("ACK"), documentId: ediCode, originalControlId: ediCode,
  originalDigest: z.string().regex(/^[a-f0-9]{64}$/), disposition: z.enum(["ACCEPTED", "REJECTED"]),
}).strict();
export const fixtureEnvelope = z.union([
  fixtureAck.extend(common), fixtureBody.extend(common),
]);
export const fixtureIdentity = z.object({
  ...common, documentId: ediCode, kind: z.enum(["ORDER", "INVOICE", "SHIPMENT", "STATUS", "ACK"]),
});
export type FixtureBody = z.infer<typeof fixtureBody>;
export type FixtureEnvelope = z.infer<typeof fixtureEnvelope>;
export type FixtureAck = z.infer<typeof fixtureAck>;
export type SourceSelection = z.infer<typeof sourceSelection>;

export const ediJobKinds = ["EDI_SEND", "EDI_IMPORT", "EDI_ACK_DEADLINE"] as const;
export type EdiJobKind = typeof ediJobKinds[number];
export const exceptionStates = ["EXCEPTION", "ACK_TIMEOUT", "REJECTED"] as const;
export const needsCorrectedFixture = (code: string | null) =>
  ["INVALID_FORMAT", "DOCUMENT_CONFLICT", "ENVELOPE_MISMATCH", "ACK_CONFLICT"].includes(code ?? "");

export const ediCodes: Record<string, string> = {
  RECEIVED: "Queued for validation",
  PREVIEWED: "Saved preview",
  APPROVED: "Approved and queued",
  REPLAY_QUEUED: "Requeued with the same control ID",
  SENT: "Received by the local test mailbox",
  CREATED: "Order imported and allocated",
  MATCHED: "Matched the selected SEED record",
  DUPLICATE: "Previously applied document",
  ACKNOWLEDGED: "Acknowledgment accepted",
  REJECTED: "Test receiver rejected the document",
  ACK_TIMEOUT: "Acknowledgment deadline passed",
  INVALID_FORMAT: "The document does not match the local fixture schema",
  ENVELOPE_MISMATCH: "Sender, receiver or location differs from the partner setup",
  CONTROL_CONFLICT: "This control ID already belongs to different content or a different selected source",
  DOCUMENT_CONFLICT: "This document ID already belongs to different business content",
  UNKNOWN_SKU: "At least one item is missing from the selected mapping version",
  ROUTING: "The source, customer, vendor or warehouse is unavailable for this partner",
  TOTALS: "Line amounts or totals do not reconcile",
  SOURCE_MISMATCH: "The document differs from the selected SEED source",
  SOURCE_REQUIRED: "Choose a matching invoice or package on import",
  ACK_REFERENCE: "No sent document matches this acknowledgment",
  ACK_CONFLICT: "This message already has a final acknowledgment with another outcome",
  RAW_EXPIRED: "Raw content expired after seven days",
  WORK_FAILED: "Attempts exhausted. Review the linked records before retrying",
  WORK_RETRY: "The worker rolled back this attempt and will retry",
  ACCESS_CHANGED: "The operator no longer has access to the partner, warehouse or account",
  TEST_DISABLED: "The isolated local EDI test transport is disabled",
};
