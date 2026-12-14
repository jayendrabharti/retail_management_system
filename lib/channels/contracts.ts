import { z } from "zod";

export const channelIdValue = z.string().trim().min(1).max(160);
export const externalIdentity = z.string().trim().min(1).max(100);
export const channelUnits = z.number().int().min(0).max(1_000_000);
export const moneyValue = z.string().trim().regex(/^\d{1,8}(\.\d{1,2})?$/, "Use a decimal amount with at most two places");
const rate = moneyValue.refine((value) => Number(value) <= 100, "Use a rate between 0 and 100");
export const sourceAmountsSchema = z.object({ quantity: channelUnits.min(1), subtotal: moneyValue, discount: moneyValue, tax: moneyValue }).strict();
const text = z.string().trim().min(1).max(180);
const lineSchema = z.object({
  lineId: externalIdentity, sku: externalIdentity, quantity: channelUnits.min(1),
  unitPrice: moneyValue, taxRate: rate, discountRate: rate,
  sourceAmounts: sourceAmountsSchema.optional(),
}).strict();

export const sourceOrderSchema = z.object({
  locationId: externalIdentity,
  externalCustomerId: externalIdentity.optional(),
  currency: z.string().trim().min(1).max(12).transform((value) => value.toUpperCase()),
  orderedAt: z.string().datetime({ offset: true }).transform((value) => new Date(value).toISOString()),
  shippingAmount: moneyValue,
  declaredTotal: moneyValue,
  shipping: z.object({
    name: text, line1: text, line2: text.optional(), city: text,
    region: text.optional(), postalCode: text.optional(), country: text,
    service: text.optional(),
  }).strict(),
  lines: z.array(lineSchema).min(1).max(30).refine(
    (lines) => new Set(lines.map((line) => line.lineId)).size === lines.length, "Use unique external line IDs",
  ).transform((lines) => [...lines].sort((a, b) => a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0)),
}).strict();

export const channelEventSchema = z.object({
  version: z.literal(1), eventId: externalIdentity, orderId: externalIdentity,
  revision: z.number().int().min(1).max(2147483647),
  status: z.string().trim().min(1).max(60).transform((value) => value.toUpperCase()),
  providerIssue: z.object({ code: z.string().max(50), message: z.string().max(240) }).strict().optional(),
  order: sourceOrderSchema.optional(),
}).strict();

export type SourceOrder = z.output<typeof sourceOrderSchema>;
export type ChannelEvent = z.output<typeof channelEventSchema>;

export const normalizedStatus = z.enum(["CONFIRMED", "CANCELLED"]);
export const aliasSchema = z.record(z.string(), normalizedStatus);
export const channelKinds = ["CHANNEL_INVENTORY", "CHANNEL_SHIPMENT"] as const;
