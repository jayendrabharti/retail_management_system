import { z } from "zod";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { channelAdministrator, ChannelError, fixtureChannel } from "@/lib/channels/access";
import { channelKinds } from "@/lib/channels/contracts";

export const dynamic = "force-dynamic";
const ids = z.object({ channelId: z.string().uuid(), jobId: z.string().uuid() });
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };

export async function GET(_request: Request, { params }: { params: Promise<{ channelId: string; jobId: string }> }) {
  const target = ids.safeParse(await params);
  const missing = () => new Response("Fixture export unavailable", { status: 404, headers });
  if (!target.success) return missing();
  const identity = await warehouseIdentity();
  if (!identity.businessId || !identity.userId) return missing();
  const businessId = identity.businessId;
  try {
    const actor = await channelAdministrator(prisma, businessId, identity.userId);
    const channel = await fixtureChannel(prisma, businessId, target.data.channelId);
    if (channel.queue.paused) return missing();
    await channelAdministrator(prisma, businessId, channel.operatorAuthId);
    const record = await prisma.integrationJob.findFirst({
      where: { id: target.data.jobId, businessId: actor.businessId, queueId: channel.id,
        status: "SUCCEEDED", resultCode: "FIXTURE_EXPORT_READY", kind: { in: [...channelKinds] } },
      select: { kind: true, event: { select: { id: true, type: true, payload: true, occurredAt: true, entityId: true } } },
    });
    if (!record) return missing();
    if (record.kind === "CHANNEL_INVENTORY") {
      const data = record.event.payload as { sequence?: number; sku?: string; locationId?: string } | null;
      const state = await prisma.channelStock.findFirst({ where: { id: record.event.entityId, businessId, channelId: channel.id } });
      if (!data?.sku || !data.locationId || !state || state.version !== data.sequence) {
        return new Response("A newer inventory export is available", { status: 409, headers });
      }
      const [sku, location] = await Promise.all([
        prisma.channelSku.findUnique({ where: { channelId_externalSku: { channelId: channel.id, externalSku: data.sku } } }),
        prisma.channelLocation.findUnique({ where: { channelId_externalLocationId: { channelId: channel.id, externalLocationId: data.locationId } } }),
      ]);
      if (sku?.productId !== state.productId || location?.warehouseId !== state.warehouseId) {
        return new Response("Reconcile the new channel mappings before downloading inventory", { status: 409, headers });
      }
    }
    const { id, type, occurredAt, payload } = record.event;
    return new Response(JSON.stringify({ mode: "fixture", eventId: id, type, occurredAt, data: payload }, null, 2), {
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="seed-fixture-${id}.json"` },
    });
  } catch (error) {
    if (error instanceof ChannelError) return missing();
    throw error;
  }
}
