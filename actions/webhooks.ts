"use server";

import type { Prisma } from "@prisma/client";
import { z } from "zod";
import prisma from "@/prisma/client";
import { sealConnectionSecret } from "@/lib/connections/credential-vault";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { lockIntegrationQueue } from "@/lib/integration-worker";
import { requireWarehouse, resolveWarehouseActor } from "@/lib/warehouse-access";
import { webhookDelayLimit, webhookEventNames } from "@/lib/webhooks/contracts";
import { DestinationError, localReceiverEnabled, resolveWebhookDestination } from "@/lib/webhooks/destination";
import { verifiedTestEmail, webhookMailEnabled } from "@/lib/webhooks/mail";
import { webhookBinding } from "@/lib/webhooks/worker";

class WebhookError extends Error {}

const reference = z.string().min(1).max(120);
const target = z.object({ businessId: reference, subscriptionId: z.string().uuid() });
const delay = z.number().int().min(0).max(webhookDelayLimit);
const saveInput = target.extend({
  subscriptionId: target.shape.subscriptionId.optional(),
  requestId: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Enter a subscription name").max(80),
  destination: z.string().trim().min(1).max(1000),
  warehouseId: reference,
  orderId: z.string().trim().max(120).optional(),
  eventTypes: z.array(z.enum([webhookEventNames[0], ...webhookEventNames.slice(1)]))
    .min(1, "Select at least one event").max(webhookEventNames.length),
  delaySeconds: delay,
  alert: z.boolean(),
  secret: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/, "Use a 43 to 128 character base64url signing secret").or(z.literal("")),
});

const summary = {
  id: true, name: true, warehouseId: true, destination: true, eventTypes: true,
  orderIdFilter: true, delaySeconds: true, alertEmail: true, queue: { select: { paused: true } },
} satisfies Prisma.WebhookSubscriptionSelect;

async function execute<T>(run: () => Promise<T>) {
  try { return { data: await run(), error: null }; }
  catch (error) {
    if (error instanceof z.ZodError) return { data: null, error: error.issues[0].message };
    if (error instanceof WebhookError || error instanceof DestinationError) return { data: null, error: error.message };
    return { data: null, error: "Webhook request could not be completed. Check the workspace configuration and try again." };
  }
}

async function identity(expected: string) {
  const session = await warehouseIdentity();
  if (!session.userId || expected !== session.businessId) throw new WebhookError("Select an authorized business first");
  return { ...session, userId: session.userId, businessId: expected };
}

async function administrator(db: Prisma.TransactionClient, userId: string, businessId: string) {
  const actor = await resolveWarehouseActor(db, userId, businessId).catch((error: unknown) => {
    if (error instanceof Error && error.message === "Business not found or access denied") throw new WebhookError(error.message);
    throw error;
  });
  if (!actor.isAdmin) throw new WebhookError("Only a business administrator can manage webhooks");
  return actor;
}

async function requireSubscription(tx: Prisma.TransactionClient, session: Awaited<ReturnType<typeof identity>>, id: string) {
  const actor = await administrator(tx, session.userId, session.businessId);
  const row = await tx.webhookSubscription.findUnique({
    where: { id_businessId: { id, businessId: session.businessId } },
    select: { id: true, warehouseId: true, queue: { select: { paused: true } } },
  });
  if (!row) throw new WebhookError("Subscription not found or access denied");
  await requireWarehouse(tx, actor, row.warehouseId);
  return row;
}

export async function getWebhooksAction(input: { businessId: string }) {
  return execute(async () => {
    const session = await identity(reference.parse(input.businessId));
    await administrator(prisma, session.userId, session.businessId);
    const [warehouses, subscriptions] = await Promise.all([
      prisma.warehouse.findMany({ where: { businessId: session.businessId }, select: { id: true, name: true, code: true }, orderBy: { name: "asc" } }),
      prisma.webhookSubscription.findMany({
        where: { businessId: session.businessId }, select: summary, orderBy: { createdAt: "desc" },
      }),
    ]);
    return {
      warehouses, subscriptions, localReceiver: localReceiverEnabled(),
      alertEmail: webhookMailEnabled() ? verifiedTestEmail({ email: session.email, email_confirmed_at: session.emailConfirmedAt }) : null,
    };
  });
}

export async function saveWebhookAction(input: z.input<typeof saveInput>) {
  return execute(async () => {
    const data = saveInput.parse(input);
    const session = await identity(data.businessId);
    const actor = await administrator(prisma, session.userId, data.businessId);
    await requireWarehouse(prisma, actor, data.warehouseId).catch((error: unknown) => {
      if (error instanceof Error && error.message === "Warehouse not found or access denied") throw new WebhookError(error.message);
      throw error;
    });
    if (data.subscriptionId) await requireSubscription(prisma, session, data.subscriptionId);
    else {
      if (!data.secret) throw new WebhookError("Enter a signing secret");
      if (!data.requestId) throw new WebhookError("Reload the form before creating a subscription");
    }
    const alertEmail = data.alert && webhookMailEnabled()
      ? verifiedTestEmail({ email: session.email, email_confirmed_at: session.emailConfirmedAt }) : null;
    if (data.alert && !alertEmail) throw new WebhookError("A verified local test email is required");
    const existing = await resolveWebhookDestination(data.destination).catch((error: unknown) => {
      if (error instanceof DestinationError) throw error;
      throw new WebhookError("The destination could not be resolved. Check the hostname and try again.");
    });
    const id = (data.subscriptionId ?? data.requestId)!;
    const sealedSecret = data.secret ? sealConnectionSecret({ secret: data.secret }, webhookBinding(data.businessId, id)) : undefined;
    return prisma.$transaction(async (tx) => {
      await lockIntegrationQueue(tx, data.businessId, id);
      const current = await administrator(tx, session.userId, data.businessId);
      await requireWarehouse(tx, current, data.warehouseId);
      if (data.orderId && !await tx.fulfillmentOrder.findFirst({
        where: { id: data.orderId, warehouseId: data.warehouseId, businessId: data.businessId }, select: { id: true },
      })) throw new WebhookError("The filter order was not found in the selected warehouse");
      const fields = {
        name: data.name, destination: existing.url.href, eventTypes: [...new Set(data.eventTypes)],
        orderIdFilter: data.orderId || null, delaySeconds: data.delaySeconds, alertEmail, operatorAuthId: session.userId,
      };
      if (data.subscriptionId) {
        const subscription = await requireSubscription(tx, session, id);
        if (subscription.warehouseId !== data.warehouseId) throw new WebhookError("The subscription warehouse is fixed after creation");
        if (sealedSecret && !subscription.queue.paused) throw new WebhookError("Pause this subscription before rotating its signing secret");
        return tx.webhookSubscription.update({
          where: { id_businessId: { id, businessId: data.businessId } }, data: { ...fields, sealedSecret },
          select: { id: true },
        });
      }
      const duplicate = await tx.webhookSubscription.findUnique({
        where: { id_businessId: { id, businessId: data.businessId } }, select: { id: true },
      });
      if (duplicate) return duplicate;
      await tx.integrationQueue.create({ data: { id, businessId: data.businessId } });
      return tx.webhookSubscription.create({
        data: { ...fields, id, businessId: data.businessId, warehouseId: data.warehouseId, sealedSecret: sealedSecret! },
        select: { id: true },
      });
    }, { timeout: 20_000 });
  });
}

export async function setWebhookPausedAction(input: z.input<typeof target> & { paused: boolean }) {
  return execute(async () => {
    const data = target.extend({ paused: z.boolean() }).parse(input);
    const session = await identity(data.businessId);
    await administrator(prisma, session.userId, data.businessId);
    return prisma.$transaction(async (tx) => {
      await lockIntegrationQueue(tx, data.businessId, data.subscriptionId);
      await requireSubscription(tx, session, data.subscriptionId);
      return tx.integrationQueue.update({
        where: { id_businessId: { id: data.subscriptionId, businessId: data.businessId } },
        data: { paused: data.paused }, select: { paused: true },
      });
    }, { timeout: 20_000 });
  });
}

export async function scheduleWebhookTestAction(input: z.input<typeof target> & { delaySeconds: number; requestId: string }) {
  return execute(async () => {
    const data = target.extend({ delaySeconds: delay, requestId: z.string().uuid() }).parse(input);
    const session = await identity(data.businessId);
    await administrator(prisma, session.userId, data.businessId);
    return prisma.$transaction(async (tx) => {
      await lockIntegrationQueue(tx, data.businessId, data.subscriptionId);
      const subscription = await requireSubscription(tx, session, data.subscriptionId);
      const operationId = `test:${data.subscriptionId}:${data.requestId}`;
      const event = await tx.integrationEvent.upsert({
        where: { businessId_type_operationId: { businessId: data.businessId, type: "webhook.test", operationId } },
        update: {},
        create: {
          type: "webhook.test", businessId: data.businessId, warehouseId: subscription.warehouseId,
          operationId, orderId: "", entityId: subscription.id,
        },
      });
      return tx.integrationJob.upsert({
        where: { queueId_eventId_kind: { queueId: subscription.id, eventId: event.id, kind: "WEBHOOK_DELIVERY" } },
        update: {},
        create: {
          businessId: data.businessId, queueId: subscription.id, eventId: event.id, kind: "WEBHOOK_DELIVERY",
          nextRunAt: new Date(event.occurredAt.getTime() + data.delaySeconds * 1000),
        },
        select: { id: true },
      });
    }, { timeout: 20_000 });
  });
}

export async function getWebhookHistoryAction(input: z.input<typeof target> & { before?: string }) {
  return execute(async () => {
    const data = target.extend({ before: z.string().uuid().optional() }).parse(input);
    const session = await identity(data.businessId);
    await requireSubscription(prisma, session, data.subscriptionId);
    const scope = { businessId: data.businessId, queueId: data.subscriptionId };
    if (data.before && !await prisma.integrationJob.findFirst({
      where: { ...scope, id: data.before }, select: { id: true },
    })) throw new WebhookError("Delivery not found or access denied");
    const rows = await prisma.integrationJob.findMany({
      where: scope, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 21,
      ...(data.before ? { cursor: { id: data.before }, skip: 1 } : {}),
      select: {
        id: true, status: true, kind: true, cycle: true, nextRunAt: true, resultCode: true,
        event: { select: { id: true, type: true, occurredAt: true } },
        attempts: { orderBy: { startedAt: "desc" }, take: 20, select: {
          id: true, cycle: true, startedAt: true, finishedAt: true, status: true, code: true, httpStatus: true,
        } },
      },
    });
    return { rows: rows.slice(0, 20), next: rows.length > 20 ? rows[19].id : undefined };
  });
}

export async function replayWebhookAction(input: z.input<typeof target> & { deliveryId: string; cycle: number }) {
  return execute(async () => {
    const data = target.extend({ deliveryId: z.string().uuid(), cycle: z.number().int().min(1) }).parse(input);
    const session = await identity(data.businessId);
    await administrator(prisma, session.userId, data.businessId);
    return prisma.$transaction(async (tx) => {
      await lockIntegrationQueue(tx, data.businessId, data.subscriptionId);
      await requireSubscription(tx, session, data.subscriptionId);
      const scope = { id: data.deliveryId, businessId: data.businessId, queueId: data.subscriptionId, kind: "WEBHOOK_DELIVERY" };
      const row = await tx.integrationJob.findFirst({ where: scope, select: { cycle: true, status: true } });
      if (!row) throw new WebhookError("Delivery not found or access denied");
      const result = await tx.integrationJob.updateMany({
        where: { ...scope, cycle: data.cycle, status: { in: ["FAILED", "SUCCEEDED"] } },
        data: { status: "READY", cycle: { increment: 1 }, attemptsUsed: 0, resultCode: null, nextRunAt: new Date() },
      });
      return { queued: result.count === 1 };
    }, { timeout: 20_000 });
  });
}
