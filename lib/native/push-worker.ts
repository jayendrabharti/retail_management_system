import "server-only";
import type { IntegrationJob, Prisma } from "@prisma/client";
import { z } from "zod";
import type { JobResult } from "@/lib/integration-worker";
import { resolveWarehouseActor, requireWarehouse } from "@/lib/warehouse-access";
import { nativePushEvents, pushConfiguration, pushReceiptKind, pushSendKind } from "@/lib/native/push-config";

type Tx = Prisma.TransactionClient;
const ticket = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), id: z.string().uuid() }),
  z.object({ status: z.literal("error"), details: z.object({ error: z.string() }).optional() }),
]);
const receipt = z.object({ status: z.enum(["ok", "error"]), details: z.object({ error: z.string() }).optional() });
const ok = (code: string): JobResult => ({ outcome: "success", code });
const fail = (code: string, httpStatus?: number): JobResult => ({ outcome: "fail", code, httpStatus });
const retry = (code: string, retryAfterMs?: number): JobResult => ({ outcome: "retry", code, retryAfterMs });

async function subscription(tx: Tx, job: IntegrationJob, projectId: string) {
  const raw = await tx.nativePushSubscription.findUnique({ where: { id_businessId: { id: job.queueId, businessId: job.businessId } },
    select: { deviceId: true } });
  if (!raw) return null;
  const live = await tx.$queryRaw<{ id: string }[]>`
    SELECT d.id FROM native_devices d JOIN users u ON u.id = d."userId"
    WHERE d.id = ${raw.deviceId}::uuid AND d."revokedAt" IS NULL AND u."isActive"
      AND d."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
    FOR SHARE OF d, u
  `;
  if (!live.length) return null;
  await tx.$queryRaw`SELECT id FROM native_push_subscriptions WHERE id = ${job.queueId} FOR UPDATE`;
  const row = await tx.nativePushSubscription.findFirst({ where: { id: job.queueId, businessId: job.businessId,
    revokedAt: null, projectId }, include: { device: { select: { user: { select: { userId: true } } } } } });
  if (!row) return null;
  try {
    const actor = await resolveWarehouseActor(tx, row.device.user.userId, row.businessId);
    await requireWarehouse(tx, actor, row.warehouseId);
    return row;
  } catch { return null; }
}

export function createNativePushHandlers(request = fetch) {
  async function expo(path: "send" | "getReceipts", body: unknown, key: string) {
    return request("https://exp.host/--/api/v2/push/" + path, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(8000), redirect: "error", body: JSON.stringify(body),
    });
  }

  async function close(tx: Tx, id: string) {
    await tx.nativePushSubscription.update({ where: { id }, data: { revokedAt: new Date() } });
  }
  return {
    [pushSendKind]: { retryExpiredLease: false, async run(tx: Tx, job: IntegrationJob): Promise<JobResult> {
      const config = pushConfiguration();
      if (!config) return fail("PUSH_DISABLED");
      const row = await subscription(tx, job, config.projectId);
      if (!row) return ok("ACCESS_OR_DEVICE_CHANGED");
      const event = await tx.integrationEvent.findFirst({ where: { id: job.eventId, businessId: job.businessId,
        warehouseId: row.warehouseId }, select: { type: true } });
      if (!event || !nativePushEvents.has(event.type)) return fail("EVENT_SCOPE_MISMATCH");
      let response;
      try {
        response = await expo("send", { to: row.token, title: "SEED Warehouse",
          body: "Warehouse activity is available. Open SEED to review.", channelId: "warehouse" }, config.accessToken);
      } catch { return fail("SEND_UNCONFIRMED"); }
      if (response.status === 429) return retry("EXPO_RATE_LIMIT");
      if (!response.ok) return fail("EXPO_SEND_REJECTED", response.status);
      const result = z.object({ data: ticket }).safeParse(await response.json().catch(() => null));
      if (!result.success) return fail("SEND_UNCONFIRMED");
      if (result.data.data.status === "error") {
        if (result.data.data.details?.error === "DeviceNotRegistered") {
          await close(tx, row.id);
          return fail("DEVICE_NOT_REGISTERED");
        }
        if (result.data.data.details?.error === "MessageRateExceeded") return retry("EXPO_RATE_LIMIT");
        return fail("EXPO_TICKET_REJECTED");
      }
      await tx.nativePushTicket.create({ data: { queueId: row.id, businessId: row.businessId,
        eventId: job.eventId, ticketId: result.data.data.id } });
      await tx.integrationJob.create({ data: { businessId: row.businessId, queueId: row.id, eventId: job.eventId,
        kind: pushReceiptKind, nextRunAt: new Date(Date.now() + 15 * 60_000) } });
      return ok("EXPO_ACCEPTED");
    } },
    [pushReceiptKind]: { async run(tx: Tx, job: IntegrationJob): Promise<JobResult> {
      const config = pushConfiguration();
      if (!config) return fail("PUSH_DISABLED");
      const row = await subscription(tx, job, config.projectId);
      if (!row) return ok("ACCESS_OR_DEVICE_CHANGED");
      const saved = await tx.nativePushTicket.findFirst({ where: { queueId: row.id, businessId: row.businessId,
        eventId: job.eventId }, select: { ticketId: true } });
      if (!saved) return fail("PUSH_TICKET_MISSING");
      let response;
      try { response = await expo("getReceipts", { ids: [saved.ticketId] }, config.accessToken); }
      catch { return retry("RECEIPT_UNAVAILABLE", 300000); }
      if (response.status === 429 || response.status >= 500) return retry("RECEIPT_UNAVAILABLE", 300000);
      if (!response.ok) return fail("EXPO_RECEIPT_REJECTED", response.status);
      const result = z.object({ data: z.record(z.string(), receipt) }).safeParse(await response.json().catch(() => null));
      if (!result.success) return retry("RECEIPT_UNAVAILABLE", 300000);
      const delivery = result.data.data[saved.ticketId];
      if (!delivery) return retry("RECEIPT_PENDING", 300000);
      if (delivery.status === "ok") return ok("DELIVERED_TO_PLATFORM");
      if (delivery.details?.error === "DeviceNotRegistered") {
        await close(tx, row.id);
        return fail("DEVICE_NOT_REGISTERED");
      }
      return fail("EXPO_RECEIPT_REJECTED");
    } },
  };
}

