import "server-only";

import type { Prisma } from "@prisma/client";
import type { WebhookEventType } from "@/lib/webhooks/contracts";
import { nativePushEvents, pushConfiguration, pushSendKind } from "@/lib/native/push-config";

type Tx = Prisma.TransactionClient;

// The caller supplies a durable operation ID and its existing business transaction.
export async function appendIntegrationEvent(tx: Tx, input: {
  businessId: string;
  warehouseId: string;
  operationId: string;
  type: WebhookEventType;
  entityId: string;
  orderId: string;
}) {
  const { operationId, ...fields } = input;
  const event = await tx.integrationEvent.create({ data: { ...fields, operationId, occurredAt: new Date() } });
  const subscriptions = await tx.webhookSubscription.findMany({
    where: {
      businessId: event.businessId,
      warehouseId: event.warehouseId,
      eventTypes: { has: event.type },
      OR: [{ orderIdFilter: null }, { orderIdFilter: event.orderId }],
    },
    select: { id: true, delaySeconds: true },
  });
  if (subscriptions.length) {
    await tx.integrationJob.createMany({
      data: subscriptions.map((subscription) => ({
        businessId: event.businessId, queueId: subscription.id, eventId: event.id, kind: "WEBHOOK_DELIVERY",
        nextRunAt: new Date(event.occurredAt.getTime() + subscription.delaySeconds * 1000),
      })),
    });
  }
  const push = nativePushEvents.has(event.type) ? pushConfiguration() : null;
  if (push) {
    const devices = await tx.nativePushSubscription.findMany({ where: {
      businessId: event.businessId, warehouseId: event.warehouseId, projectId: push.projectId, revokedAt: null,
      device: { revokedAt: null, expiresAt: { gt: event.occurredAt }, user: { isActive: true } },
    }, select: { id: true } });
    if (devices.length) await tx.integrationJob.createMany({
      data: devices.map(({ id }) => ({ businessId: event.businessId, queueId: id, eventId: event.id,
        kind: pushSendKind, nextRunAt: event.occurredAt })),
      skipDuplicates: true,
    });
  }
  return event;
}
