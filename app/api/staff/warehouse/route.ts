import { z } from "zod";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { stationQuery, stationWrite, stationId, scopeKey } from "@/lib/staff-warehouse/contracts";
import { checkStationWrite, executeStationWrite } from "@/lib/staff-warehouse/commands";
import { readStation, StationReadError } from "@/lib/staff-warehouse/read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const outcomeQuery = z.object({ operation: z.string().uuid(), warehouse: stationId, context: scopeKey });
const json = (body: unknown, status = 200) => Response.json(body, { status,
  headers: { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" } });
const failure = (error: string, status: number) => json({ error }, status);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parameters = Object.fromEntries(url.searchParams);
  if (parameters.operation !== undefined) {
    const lookup = outcomeQuery.safeParse(parameters);
    if (!lookup.success) return failure("The previous request reference is invalid.", 400);
    try {
      const identity = await warehouseIdentity();
      if (identity.authUnavailable) return failure("Sign-in verification is unavailable.", 503);
      const found = await checkStationWrite(lookup.data);
      return json({ recorded: !!found, packageId: found?.entityId ?? null });
    } catch (error) {
      if (error instanceof Error && /access denied|account changed|Sign in|No business selected/.test(error.message)) {
        return failure("The previous request is unavailable in this account or warehouse.", 403);
      }
      return failure("Request status is temporarily unavailable.", 503);
    }
  }
  const query = stationQuery.safeParse({ tab: "inventory", ...parameters });
  if (!query.success) return failure(query.error.issues[0].message, 400);
  try {
    const identity = await warehouseIdentity();
    if (identity.authUnavailable) return failure("Sign-in verification is unavailable.", 503);
    const state = await prisma.$transaction((tx) => readStation(tx, identity, query.data), { isolationLevel: "RepeatableRead" });
    return json(state);
  } catch (error) {
    if (error instanceof StationReadError) return failure(error.message, error.status);
    console.error("Warehouse mobile read failed", error instanceof Error ? error.name : "Unknown");
    return failure("Warehouse data could not be refreshed. Try again.", 503);
  }
}

async function readCommand(request: Request) {
  if (!request.body) throw new Error("Missing request body.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return JSON.parse(Buffer.concat(chunks, length).toString("utf8")) as unknown;
    length += value.byteLength;
    if (length > 16_000) {
      await reader.cancel();
      throw new Error("Request is too large.");
    }
    chunks.push(value);
  }
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  const forwarded = request.headers.get("x-forwarded-proto");
  const protocol = forwarded === "http" || forwarded === "https" ? forwarded + ":" : url.protocol;
  const sameOrigin = origin && (origin === url.origin || (host && origin === protocol + "//" + host));
  const fetchSite = request.headers.get("sec-fetch-site");
  if (!sameOrigin || (fetchSite && fetchSite !== "same-origin") ||
      !/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return failure("Open Warehouse mobile to submit this request.", 403);
  }
  const body = await readCommand(request).catch(() => null);
  const parsed = stationWrite.safeParse(body);
  if (!parsed.success) return failure(body ? parsed.error.issues[0].message : "The request is invalid or too large.", 400);
  const result = await executeStationWrite(parsed.data);
  if (!result.error) return json({ id: result.id, applied: result.applied });
  if (/business or account changed|access denied|Sign in|No business selected/.test(result.error)) return failure(result.error, 403);
  if (result.error.startsWith("The request could not be completed")) return failure(result.error, 503);
  return failure(result.error, 422);
}

