import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { WarehouseSessionEnded, type WarehouseRequestAuthorization } from "@/lib/warehouse-workflow-write";
import { NativeError } from "@/lib/native/http";

type Tx = Prisma.TransactionClient;
const keyPrefix = "seed_native_";
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const unauthorized = () => new NativeError(401, "DEVICE_SESSION_ENDED", "This device session expired or was revoked. Sign in again.");

export function nativeCredential(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer (seed_native_[A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) throw unauthorized();
  return tokenHash(token);
}

export async function lockNativeAccount(tx: Tx, userId: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${"native-device-account:" + userId}, 0))`;
}

export async function activeDevice(tx: Tx, hash: string, hold = false) {
  if (hold) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT d.id FROM native_devices d JOIN users u ON u.id = d."userId"
      WHERE d."tokenHash" = ${hash} AND d."revokedAt" IS NULL AND u."isActive"
        AND d."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
      FOR SHARE OF d, u
    `;
    if (!rows.length) throw unauthorized();
  }
  const device = await tx.nativeDevice.findFirst({ where: { tokenHash: hash, revokedAt: null,
    expiresAt: { gt: new Date() }, user: { isActive: true } }, select: {
    id: true, userId: true, expiresAt: true, user: { select: { userId: true } },
  } });
  if (!device) throw unauthorized();
  return { id: device.id, userId: device.userId, authId: device.user.userId, expiresAt: device.expiresAt };
}

export async function nativeWarehouseAuthorization(db: PrismaClient, hash: string, businessId: string): Promise<WarehouseRequestAuthorization> {
  const device = await activeDevice(db, hash);
  return { userId: device.authId, businessId, async recheck(tx) {
    try {
      if ((await activeDevice(tx, hash, true)).id !== device.id) throw unauthorized();
    } catch (error) {
      if (error instanceof NativeError) throw new WarehouseSessionEnded(error.message);
      throw error;
    }
  } };
}

export async function enrollDevice(db: PrismaClient, authId: string, input: {
  installationId: string; platform: "android" | "ios"; name: string;
}) {
  return db.$transaction(async (tx) => {
    const user = await tx.user.findFirst({ where: { userId: authId, isActive: true, OR: [
      { ownedBusinesses: { some: { isActive: true } } },
      { businessUsers: { some: { isActive: true, business: { isActive: true } } } },
    ] }, select: { id: true } });
    if (!user) throw new NativeError(403, "STAFF_REQUIRED", "An active staff account is required.");
    await lockNativeAccount(tx, user.id);
    const now = new Date();
    const old = await tx.nativeDevice.findMany({ where: { userId: user.id, installationId: input.installationId, revokedAt: null },
      select: { id: true } });
    await tx.nativeDevice.updateMany({ where: { id: { in: old.map(({ id }) => id) } }, data: { revokedAt: now } });
    await tx.nativePushSubscription.updateMany({ where: { deviceId: { in: old.map(({ id }) => id) }, revokedAt: null }, data: { revokedAt: now } });
    const token = keyPrefix + randomBytes(32).toString("base64url");
    const row = await tx.nativeDevice.create({ data: { ...input, userId: user.id, tokenHash: tokenHash(token),
      expiresAt: new Date(now.getTime() + 7 * 86400000) }, select: { id: true, expiresAt: true } });
    return { token, deviceId: row.id, expiresAt: row.expiresAt.toISOString() };
  });
}

export async function revokeDevice(tx: Tx, userId: string, deviceId: string) {
  const row = await tx.nativeDevice.findFirst({ where: { id: deviceId, userId }, select: { id: true } });
  if (!row) throw new NativeError(404, "DEVICE_NOT_FOUND", "This device does not belong to your account.");
  const revokedAt = new Date();
  await tx.nativeDevice.updateMany({ where: { id: row.id, userId, revokedAt: null }, data: { revokedAt } });
  await tx.nativePushSubscription.updateMany({ where: { deviceId: row.id, revokedAt: null }, data: { revokedAt } });
}

