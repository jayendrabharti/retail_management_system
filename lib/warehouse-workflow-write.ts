import type { Prisma } from "@prisma/client";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { lockBusinessStock, requireWarehouse, resolveWarehouseActor, type WarehouseActor, type WarehousePermission } from "@/lib/warehouse-access";

type Tx = Prisma.TransactionClient;
type Operation = { warehouseId: string; operationId: string; lineId?: string; quantity?: number };
export type WarehouseRequestAuthorization = {
  userId: string;
  businessId: string;
  recheck: (tx: Tx) => Promise<void>;
};
export class WarehouseSessionEnded extends Error {}

export async function withWarehouseLock<T>(
  warehouseId: string, permission: WarehousePermission, work: (tx: Tx, actor: WarehouseActor) => Promise<T>,
  authorization?: WarehouseRequestAuthorization,
) {
  const identity = authorization ?? await warehouseIdentity();
  if (!identity.userId) throw new Error("Sign in to access this business");
  if (!identity.businessId) throw new Error("No business selected");
  const businessId = identity.businessId;
  return prisma.$transaction(async (tx) => {
    await lockBusinessStock(tx, businessId);
    await authorization?.recheck(tx);
    const actor = await resolveWarehouseActor(tx, identity.userId, businessId);
    await requireWarehouse(tx, actor, warehouseId, permission);
    return work(tx, actor);
  }, { timeout: 15000 });
}

export function recordWarehouseOperation<T extends Operation>(
  data: T, kind: string, permission: WarehousePermission,
  apply: (tx: Tx, actor: WarehouseActor, request: T) => Promise<string>,
  authorize?: (actor: WarehouseActor) => void,
  matchesPreviousPayload?: (payload: string) => boolean,
  authorization?: WarehouseRequestAuthorization,
) {
  const payload = JSON.stringify(data);
  return withWarehouseLock(data.warehouseId, permission, async (tx, actor) => {
    authorize?.(actor);
    const key = { businessId: actor.businessId, operationId: data.operationId };
    const previous = await tx.warehouseWorkflowOperation.findUnique({ where: { businessId_operationId: key } });
    if (previous) {
      if (previous.kind !== kind || previous.warehouseId !== data.warehouseId ||
          (authorization && previous.actorId !== actor.actorId) ||
          (previous.payload !== payload && !matchesPreviousPayload?.(previous.payload))) {
        throw new Error("This operation ID was already used for a different request");
      }
      return { id: previous.entityId, applied: false, error: null };
    }
    const entityId = await apply(tx, actor, data);
    await tx.warehouseWorkflowOperation.create({
      data: { ...key, warehouseId: data.warehouseId, actorId: actor.actorId,
        kind, payload, entityId, lineId: data.lineId, quantity: data.quantity },
    });
    return { id: entityId, applied: true, error: null };
  }, authorization);
}
