import { z } from "zod";
import { stationId } from "@/lib/staff-warehouse/contracts";

const phone = z.string().trim().regex(/^\+[1-9]\d{7,14}$/, "Enter a phone number with its country code.");
const uuid = z.string().uuid();
const platform = z.enum(["android", "ios"]);
const deviceName = z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u);
const token = z.string().regex(/^(ExpoPushToken|ExponentPushToken)\[[A-Za-z0-9_-]{8,180}\]$/);
export const nativeAuthInput = z.discriminatedUnion("step", [
  z.object({ step: z.literal("send"), phone }),
  z.object({ step: z.literal("verify"), phone, code: z.string().regex(/^\d{6}$/, "Enter the six-digit code."),
    installationId: uuid, platform, name: deviceName }),
]);
export const deviceCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("revoke"), deviceId: uuid }),
  z.object({ action: z.literal("disable-push") }),
  z.object({ action: z.literal("enable-push"), businessId: stationId, warehouseId: stationId, token, projectId: uuid }),
]);
export type DeviceSummary = {
  id: string; name: string; platform: string; createdAt: string; expiresAt: string;
  revokedAt: string | null; current: boolean;
};
export type NativeDeviceView = {
  devices: DeviceSummary[];
  notifications: { available: boolean; enabled: boolean; registered: boolean; businessId?: string; warehouseId?: string };
};
export type NativeSession = { token: string; deviceId: string; expiresAt: string };

