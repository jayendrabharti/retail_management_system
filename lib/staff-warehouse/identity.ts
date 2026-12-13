import "server-only";
import { createHash } from "node:crypto";
import type { WarehouseActor } from "@/lib/warehouse-access";

export const stationContext = (actor: Pick<WarehouseActor, "actorId" | "businessId">) =>
  createHash("sha256").update(JSON.stringify([actor.actorId, actor.businessId])).digest("hex");

export function requireStationContext(actor: WarehouseActor, expected?: string) {
  if (expected !== undefined && stationContext(actor) !== expected) throw new Error("Your business or account changed. Reload Warehouse mobile.");
}

