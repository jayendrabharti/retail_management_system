import "server-only";
import { createWarehousePackage, updateWarehousePackage } from "@/lib/warehouse-packages";
import { withWarehouseLock, type WarehouseRequestAuthorization } from "@/lib/warehouse-workflow-write";
import { requireStationContext } from "@/lib/staff-warehouse/identity";
import type { stationWrite } from "@/lib/staff-warehouse/contracts";
import type { z } from "zod";

type StationOperation = { warehouse: string; context: string; operation: string };
const discardedKind = "native-package-discarded";

export async function executeStationWrite(data: z.output<typeof stationWrite>, authorization?: WarehouseRequestAuthorization) {
  const { context, warehouseId, operationId, command } = data;
  const base = { warehouseId, operationId };
  return command.change === "pick"
    ? createWarehousePackage({ ...base, orderId: command.orderId, lines: command.lines }, context, authorization)
    : updateWarehousePackage({ ...base, ...command }, context, authorization);
}

export async function checkStationWrite(data: StationOperation, authorization?: WarehouseRequestAuthorization) {
  const { warehouse, context, operation } = data;
  return withWarehouseLock(warehouse, "canPack", (tx, actor) => {
    requireStationContext(actor, context);
    return tx.warehouseWorkflowOperation.findFirst({ where: {
      businessId: actor.businessId, warehouseId: warehouse, actorId: actor.actorId,
      operationId: operation, kind: { startsWith: "package-" },
    }, select: { entityId: true } });
  }, authorization);
}

export async function reconcileNativeStationWrite(
  data: StationOperation, authorization: WarehouseRequestAuthorization, discard: boolean,
) {
  const { warehouse, context, operation } = data;
  return withWarehouseLock(warehouse, "canPack", async (tx, actor) => {
    requireStationContext(actor, context);
    const key = { businessId: actor.businessId, operationId: operation };
    const previous = await tx.warehouseWorkflowOperation.findUnique({ where: { businessId_operationId: key } });
    if (previous) {
      const sameScope = previous.actorId === actor.actorId && previous.warehouseId === warehouse;
      if (sameScope && previous.kind.startsWith("package-")) return { recorded: true, packageId: previous.entityId };
      if (sameScope && previous.kind === discardedKind) return { recorded: false, packageId: null, discarded: true };
      if (discard) throw new Error("This request is unavailable in this warehouse or account.");
    }
    if (!discard) return { recorded: false, packageId: null };
    // Reserve the same operation key under the stock lock so a delayed request cannot apply after recovery.
    await tx.warehouseWorkflowOperation.create({ data: {
      ...key, warehouseId: warehouse, actorId: actor.actorId, kind: discardedKind, payload: "{}", entityId: operation,
    } });
    return { recorded: false, packageId: null, discarded: true };
  }, authorization);
}

