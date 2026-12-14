import prisma from "@/prisma/client";
import { resolveWarehouseActor, requireWarehouse } from "@/lib/warehouse-access";
import { activeDevice, lockNativeAccount, nativeCredential, revokeDevice } from "@/lib/native/devices";
import { NativeError, nativeBody, nativeFailure, nativeJson, requireNativeEnabled } from "@/lib/native/http";
import { deviceCommand } from "@/lib/native/contracts";
import { pushConfiguration } from "@/lib/native/push-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    requireNativeEnabled();
    const hash = nativeCredential(request);
    return nativeJson(await prisma.$transaction(async (tx) => {
      const device = await activeDevice(tx, hash, true);
      const config = pushConfiguration();
      const rows = await tx.nativeDevice.findMany({ where: { userId: device.userId }, take: 30,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, platform: true, name: true, createdAt: true, expiresAt: true, revokedAt: true },
      });
      const subscription = await tx.nativePushSubscription.findFirst({ where: {
        deviceId: device.id, revokedAt: null,
      }, select: { businessId: true, warehouseId: true, projectId: true } });
      let notifications = { available: !!config, enabled: false, registered: !!subscription,
        businessId: undefined as string | undefined, warehouseId: undefined as string | undefined };
      if (config && subscription?.projectId === config.projectId) {
        const { businessId, warehouseId } = subscription;
        try {
          const actor = await resolveWarehouseActor(tx, device.authId, businessId);
          await requireWarehouse(tx, actor, warehouseId);
          notifications = { available: true, enabled: true, registered: true, businessId, warehouseId };
        } catch { /* The worker independently rechecks warehouse authorization before delivery. */ }
      }
      return { devices: rows.map((row) => ({ ...row, current: row.id === device.id })), notifications };
    }));
  } catch (error) { return nativeFailure(error); }
}

export async function POST(request: Request) {
  try {
    requireNativeEnabled();
    const hash = nativeCredential(request);
    const command = deviceCommand.parse(await nativeBody(request));
    const initial = await activeDevice(prisma, hash);
    return nativeJson(await prisma.$transaction(async (tx) => {
      await lockNativeAccount(tx, initial.userId);
      const device = await activeDevice(tx, hash, true);
      if (command.action === "revoke") {
        await revokeDevice(tx, device.userId, command.deviceId);
        return { revoked: true };
      }
      const where = { deviceId: device.id, revokedAt: null };
      if (command.action === "disable-push") {
        await tx.nativePushSubscription.updateMany({ where, data: { revokedAt: new Date() } });
        return { enabled: false };
      }
      const config = pushConfiguration();
      if (!config || config.projectId !== command.projectId) {
        throw new NativeError(503, "PUSH_UNAVAILABLE", "Push notifications are not configured for this build.");
      }
      try {
        const actor = await resolveWarehouseActor(tx, device.authId, command.businessId);
        await requireWarehouse(tx, actor, command.warehouseId);
      } catch {
        throw new NativeError(403, "WAREHOUSE_DENIED", "This warehouse is unavailable for notifications.");
      }
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${"expo-native-token:" + command.token}, 0))`;
      const current = await tx.nativePushSubscription.findFirst({ where, select: {
        token: true, projectId: true, businessId: true, warehouseId: true,
      } });
      if (current?.token === command.token && current.projectId === command.projectId &&
          current.businessId === command.businessId && current.warehouseId === command.warehouseId) return { enabled: true };
      await tx.nativePushSubscription.updateMany({ where: { revokedAt: null,
        OR: [{ deviceId: device.id }, { token: command.token }] }, data: { revokedAt: new Date() } });
      const queue = await tx.integrationQueue.create({ data: { businessId: command.businessId }, select: { id: true } });
      await tx.nativePushSubscription.create({ data: { id: queue.id, deviceId: device.id, businessId: command.businessId,
        warehouseId: command.warehouseId, token: command.token, projectId: command.projectId,
      } });
      return { enabled: true };
    }));
  } catch (error) { return nativeFailure(error); }
}

