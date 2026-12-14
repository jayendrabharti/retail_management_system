import "server-only";

import type { IntegrationJob, Prisma, WebhookSubscription } from "@prisma/client";
import { createHmac } from "node:crypto";
import { z } from "zod";
import { openConnectionSecret } from "@/lib/connections/credential-vault";
import { saveBusinessNotification } from "@/lib/notification-store";
import { requireWarehouse, resolveWarehouseActor } from "@/lib/warehouse-access";
import { postWebhook } from "@/lib/webhooks/destination";
import { sendWebhookFailureMail, verifyAlertRecipient, webhookMailEnabled } from "@/lib/webhooks/mail";

const secretSchema = z.object({ secret: z.string().min(32) });
export const webhookBinding = (businessId: string, reference: string) => ({ purpose: "webhook-signing" as const, businessId, reference });

export async function deliverSignedWebhook(subscription: WebhookSubscription,
  event: { id: string; type: string; version: number; occurredAt: Date; data: Record<string, unknown> }) {
  let secret: string;
  try {
    secret = openConnectionSecret(subscription.sealedSecret, webhookBinding(subscription.businessId, subscription.id), secretSchema).value.secret;
  } catch {
    return { outcome: "fail", code: "KEY_UNAVAILABLE" } as const;
  }
  const body = JSON.stringify({ ...event, occurredAt: event.occurredAt.toISOString() });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", secret).update(`${event.id}.${timestamp}.${body}`).digest("hex");
  return postWebhook(subscription.destination, body, {
    "seed-event-id": event.id, "seed-timestamp": timestamp, "seed-signature": "v1=" + signature,
  });
}

async function context(tx: Prisma.TransactionClient, job: IntegrationJob) {
  const subscription = await tx.webhookSubscription.findUnique({
    where: { id_businessId: { id: job.queueId, businessId: job.businessId } },
  });
  const event = await tx.integrationEvent.findUnique({
    where: { id_businessId: { id: job.eventId, businessId: job.businessId } },
  });
  if (!subscription || !event || subscription.warehouseId !== event.warehouseId) return null;
  try {
    const actor = await resolveWarehouseActor(tx, subscription.operatorAuthId, job.businessId);
    if (!actor.isAdmin) return null;
    await requireWarehouse(tx, actor, event.warehouseId);
  } catch (error) {
    if (error instanceof Error && !error.name.startsWith("Prisma")) return null;
    throw error;
  }
  return { subscription, event };
}

export const webhookHandlers = {
  WEBHOOK_DELIVERY: {
    async run(tx: Prisma.TransactionClient, job: IntegrationJob) {
      const access = await context(tx, job);
      if (!access) return { outcome: "fail", code: "SCOPE_DENIED" } as const;
      const { subscription, event } = access;
      return deliverSignedWebhook(subscription, {
        id: event.id, type: event.type, version: event.version, occurredAt: event.occurredAt,
        data: event.type === "webhook.test" ? { warehouseId: event.warehouseId } : {
          warehouseId: event.warehouseId, orderId: event.orderId, entityId: event.entityId,
        },
      });
    },
    async onFinalFailure(tx: Prisma.TransactionClient, job: IntegrationJob) {
      const access = await context(tx, job);
      if (!access) return;
      await saveBusinessNotification(tx, {
        id: "webhook-failure-" + job.id, businessId: job.businessId,
        title: "Webhook delivery failed", message: "Open Settings > Webhooks to review the delivery attempts.",
        type: "SYSTEM_ALERT", priority: "MEDIUM",
      });
      if (access.subscription.alertEmail) {
        await tx.integrationJob.upsert({
          where: { queueId_eventId_kind: { queueId: job.queueId, eventId: job.eventId, kind: "WEBHOOK_FAILURE_EMAIL" } },
          update: {},
          create: { queueId: job.queueId, eventId: job.eventId, businessId: job.businessId, kind: "WEBHOOK_FAILURE_EMAIL" },
        });
      }
    },
  },
  WEBHOOK_FAILURE_EMAIL: {
    async run(tx: Prisma.TransactionClient, job: IntegrationJob) {
      const access = await context(tx, job);
      if (!access) return { outcome: "fail", code: "SCOPE_DENIED" } as const;
      if (!webhookMailEnabled()) return { outcome: "fail", code: "MAIL_DISABLED" } as const;
      try {
        const { subscription } = access;
        const verified = await verifyAlertRecipient(subscription.operatorAuthId);
        if (!verified || verified !== subscription.alertEmail) return { outcome: "fail", code: "MAIL_UNVERIFIED" } as const;
        const delivery = await tx.integrationJob.findUniqueOrThrow({
          where: { queueId_eventId_kind: { queueId: job.queueId, eventId: job.eventId, kind: "WEBHOOK_DELIVERY" } },
          select: { id: true },
        });
        await sendWebhookFailureMail(verified, job.eventId, delivery.id);
        return { outcome: "success", code: "MAIL_SENT" } as const;
      } catch (error) {
        if (error instanceof Error && error.name.startsWith("Prisma")) throw error;
        return { outcome: "retry", code: "MAIL_RETRY" } as const;
      }
    },
  },
};
