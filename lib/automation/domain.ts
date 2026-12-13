import "server-only";

import { z } from "zod";
import type { IntegrationEvent, Prisma } from "@prisma/client";
import { defaultWarehouseId, requireWarehouse, resolveWarehouseActor } from "@/lib/warehouse-access";
import { parseWebhookDestination } from "@/lib/webhooks/destination";
import { verifyAlertRecipient, webhookMailEnabled } from "@/lib/webhooks/mail";
import { automationCodes, scanLimit, type RuleDefinition } from "@/lib/automation/contracts";
import { overdueCutoff } from "@/lib/automation/schedule";

type Tx = Prisma.TransactionClient;
type DomainEvent = Pick<IntegrationEvent, "type" | "warehouseId" | "entityId" | "orderId" | "payload">;
export const stockEvent = z.object({ previous: z.number().int(), available: z.number().int() });
export const invoiceEvent = z.object({ localDate: z.string().date(), timeZone: z.string() });
export const actionEvent = z.object({
  originId: z.string().uuid(), action: z.enum(["notify", "email", "webhook", "review", "lateFee"]),
  reference: z.string().optional(), detail: z.string().optional(),
});

export class AutomationError extends Error {
  constructor(public code: string, message = automationCodes[code] ?? "The automation request could not be completed") {
    super(message);
  }
}

export async function automationAdmin(tx: Tx, authId: string | undefined, businessId: string, warehouseId?: string) {
  try {
    const actor = await resolveWarehouseActor(tx, authId, businessId);
    if (!actor.isAdmin) throw new AutomationError("SCOPE_DENIED", "Only a business administrator can manage automation");
    if (warehouseId) await requireWarehouse(tx, actor, warehouseId);
    return actor;
  } catch (error) {
    if (error instanceof Error && ["Sign in to access this business", "Business not found or access denied",
      "Warehouse not found or access denied"].includes(error.message)) throw new AutomationError("SCOPE_DENIED");
    throw error;
  }
}

export function sandboxDestination(destination: string) {
  try { return parseWebhookDestination(destination).local; }
  catch { return false; }
}

export async function allowedActions(tx: Tx, authId: string, businessId: string, config: RuleDefinition, verifyEmail: boolean) {
  const actor = await automationAdmin(tx, authId, businessId, config.warehouseId);
  if (config.customerId && !await tx.party.findFirst({ where: { id: config.customerId, businessId, isActive: true,
    type: { in: ["CUSTOMER", "BOTH"] } }, select: { id: true } })) throw new AutomationError("SCOPE_DENIED", "Choose an active customer in this business");
  if (config.productId && !await tx.product.findFirst({ where: { id: config.productId, businessId, isActive: true,
    trackInventory: true }, select: { id: true } })) throw new AutomationError("SCOPE_DENIED", "Choose a tracked product in this business");
  if (config.orderId && !await tx.fulfillmentOrder.findFirst({ where: { id: config.orderId, businessId, warehouseId: config.warehouseId,
    ...(config.customerId ? { customerId: config.customerId } : {}) }, select: { id: true } })) {
    throw new AutomationError("SCOPE_DENIED", "Choose an order in the selected warehouse and customer scope");
  }
  const webhook = config.actions.find((action) => action.kind === "webhook");
  const subscription = webhook && await tx.webhookSubscription.findFirst({
    where: { id: webhook.subscriptionId, businessId, warehouseId: config.warehouseId },
    include: { queue: { select: { paused: true } } },
  });
  if (webhook) {
    if (!subscription || subscription.queue.paused || !sandboxDestination(subscription.destination) ||
      (subscription.orderIdFilter && subscription.orderIdFilter !== config.orderId)) throw new AutomationError("WEBHOOK_UNAVAILABLE");
    await automationAdmin(tx, subscription.operatorAuthId, businessId, subscription.warehouseId);
  }
  const email = config.actions.find((action) => action.kind === "email");
  if (email && !webhookMailEnabled()) throw new AutomationError("MAIL_DISABLED");
  if (email && verifyEmail && email.recipient !== await verifyAlertRecipient(authId)) throw new AutomationError("MAIL_UNVERIFIED");
  return { actor, subscription, email: email?.recipient };
}

export function invoiceScope(businessId: string, config: RuleDefinition, date: string): Prisma.SaleWhereInput {
  const includesLegacy = config.warehouseId === defaultWarehouseId(businessId);
  return {
    businessId,
    AND: [
      { OR: [{ warehouseId: config.warehouseId }, ...(includesLegacy ? [{ warehouseId: null }] : [])] },
      { OR: [{ status: { in: ["CONFIRMED", "SHIPPED", "DELIVERED", "COMPLETED"] } },
        ...(includesLegacy ? [{ warehouseId: null, status: "PENDING" as const }] : [])] },
    ],
    ...(config.customerId ? { partyId: config.customerId } : {}),
    invoiceNumber: { not: null },
    dueDate: { lt: overdueCutoff(date, config.daysOverdue ?? 1) },
    balanceAmount: { gt: 0, gte: config.minimumBalance ?? "0" },
  };
}

export type AutomationTarget = { id: string; reference: string; detail: string };

export async function matchingTargets(tx: Tx, businessId: string, config: RuleDefinition, event: DomainEvent,
  options: { targetId?: string; sample?: boolean } = {}): Promise<AutomationTarget[]> {
  if (event.type !== config.trigger || event.warehouseId !== config.warehouseId) throw new AutomationError("INVALID_RULE");
  if (config.trigger === "invoice.overdue") {
    const { localDate } = invoiceEvent.parse(event.payload);
    const sales = await tx.sale.findMany({
      where: { ...invoiceScope(businessId, config, localDate), id: options.targetId },
      orderBy: [{ dueDate: "asc" }, { id: "asc" }], take: scanLimit + 1,
      select: { id: true, saleNumber: true, invoiceNumber: true, dueDate: true, balanceAmount: true },
    });
    if (sales.length > scanLimit) throw new AutomationError("TOO_MANY_INVOICES");
    return sales.map(({ id, saleNumber, invoiceNumber, dueDate, balanceAmount }) => ({
      id, reference: invoiceNumber ?? "Sale " + saleNumber,
      detail: "Due " + dueDate?.toISOString().slice(0, 10) + " · Balance " + balanceAmount.toFixed(2),
    }));
  }
  if (options.targetId && options.targetId !== event.entityId) return [];
  if (config.trigger === "inventory.decreased") {
    const { previous, available } = stockEvent.parse(event.payload);
    const threshold = config.availableAtMost!;
    if (previous <= threshold || available > threshold || (config.productId && config.productId !== event.entityId)) return [];
    const item = await tx.product.findFirst({ where: { id: event.entityId, businessId, isActive: true, trackInventory: true },
      select: { id: true, sku: true, name: true } });
    const current = await tx.inventory.findFirst({ where: { businessId, warehouseId: config.warehouseId, productId: event.entityId },
      select: { availableQty: true } });
    if (!item || (!options.sample && (!current || current.availableQty > threshold))) return [];
    return [{ id: item.id, reference: item.sku + " · " + item.name, detail: "Available " + previous + " → " + available }];
  }
  if (config.orderId && config.orderId !== event.orderId) return [];
  const order = await tx.fulfillmentOrder.findFirst({
    where: { id: event.orderId, businessId, warehouseId: config.warehouseId,
      ...(config.customerId ? { customerId: config.customerId } : {}) }, select: { number: true },
  });
  if (!order) return [];
  if (config.trigger === "order.confirmed") {
    return event.entityId === event.orderId ? [{ id: event.entityId, reference: "Order #" + order.number, detail: "Order confirmed" }] : [];
  }
  const parcel = await tx.warehousePackage.findFirst({
    where: { id: event.entityId, businessId, warehouseId: config.warehouseId, orderId: event.orderId }, select: { number: true },
  });
  return parcel ? [{ id: event.entityId, reference: "Package #" + parcel.number, detail: "Order #" + order.number }] : [];
}
