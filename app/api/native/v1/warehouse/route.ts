import { z } from "zod";
import prisma from "@/prisma/client";
import { stationQuery, stationWrite, stationId, scopeKey } from "@/lib/staff-warehouse/contracts";
import { readStation, StationReadError } from "@/lib/staff-warehouse/read";
import { executeStationWrite, reconcileNativeStationWrite } from "@/lib/staff-warehouse/commands";
import { WarehouseSessionEnded } from "@/lib/warehouse-workflow-write";
import { activeDevice, nativeCredential, nativeWarehouseAuthorization } from "@/lib/native/devices";
import { NativeError, nativeBody, nativeFailure, nativeJson, requireNativeEnabled } from "@/lib/native/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const check = z.object({ businessId: stationId, warehouse: stationId, context: scopeKey, operation: z.string().uuid() });
const write = stationWrite.extend({ businessId: stationId });
const discard = check.extend({ action: z.literal("discard") });

function warehouseFailure(error: unknown) {
  if (error instanceof NativeError) return nativeFailure(error);
  if (error instanceof StationReadError) return nativeFailure(new NativeError(error.status, "WAREHOUSE_READ", error.message));
  if (error instanceof WarehouseSessionEnded) return nativeFailure(new NativeError(401, "DEVICE_SESSION_ENDED", error.message));
  if (error instanceof Error && error.message === "This request is unavailable in this warehouse or account.") {
    return nativeFailure(new NativeError(409, "OPERATION_CONFLICT", error.message));
  }
  if (error instanceof Error && /access denied|account changed|Sign in|No business selected/.test(error.message)) {
    return nativeFailure(new NativeError(403, "WAREHOUSE_DENIED", error.message));
  }
  return nativeFailure(error);
}

export async function GET(request: Request) {
  try {
    requireNativeEnabled();
    const hash = nativeCredential(request);
    const query = Object.fromEntries(new URL(request.url).searchParams);
    if (query.operation !== undefined) {
      const parsed = check.parse(query);
      const authorization = await nativeWarehouseAuthorization(prisma, hash, parsed.businessId);
      return nativeJson(await reconcileNativeStationWrite(parsed, authorization, false));
    }
    const input = stationQuery.parse({ tab: "inventory", ...query });
    const businessId = stationId.optional().parse(query.businessId);
    const state = await prisma.$transaction(async (tx) => {
      const device = await activeDevice(tx, hash, true);
      return readStation(tx, { userId: device.authId, businessId }, input);
    }, { isolationLevel: "RepeatableRead" });
    return nativeJson(state);
  } catch (error) { return warehouseFailure(error); }
}

export async function POST(request: Request) {
  try {
    requireNativeEnabled();
    const hash = nativeCredential(request);
    const body = await nativeBody(request);
    const input = body && typeof body === "object" && "action" in body ? discard.parse(body) : write.parse(body);
    const authorization = await nativeWarehouseAuthorization(prisma, hash, input.businessId);
    if ("action" in input) return nativeJson(await reconcileNativeStationWrite(input, authorization, true));
    const result = await executeStationWrite(input, authorization);
    if (!result.error) return nativeJson({ id: result.id, applied: result.applied });
    if (/business or account changed|access denied|Sign in|No business selected/.test(result.error)) {
      throw new NativeError(403, "WAREHOUSE_DENIED", result.error);
    }
    if (result.error.startsWith("The request could not be completed")) throw new NativeError(503, "UNCONFIRMED", result.error);
    throw new NativeError(422, "WAREHOUSE_VALIDATION", result.error);
  } catch (error) { return warehouseFailure(error); }
}

