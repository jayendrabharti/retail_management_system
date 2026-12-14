import type { Prisma, PrismaClient } from "@prisma/client";

type WarehouseDb = Pick<PrismaClient, "business" | "warehouse">;
export type WarehousePermission = "canView" | "canReceive" | "canPack" | "canTransfer";

export const defaultWarehouseId = (businessId: string) => `default:${businessId}`;

export async function resolveWarehouseActor(
  db: WarehouseDb,
  userId: string | undefined,
  businessId: string | undefined,
) {
  if (!userId) throw new Error("Sign in to access this business");
  if (!businessId) throw new Error("No business selected");
  const identity = { userId, isActive: true };
  const membership = { user: identity, isActive: true };
  const business = await db.business.findFirst({
    where: { id: businessId, isActive: true, OR: [{ owner: identity }, { users: { some: membership } }] },
    select: {
      id: true,
      owner: { select: { id: true, userId: true } },
      users: { where: membership, select: { id: true, userId: true, role: true }, take: 1 },
    },
  });
  const member = business?.users[0];
  const owner = business?.owner.userId === userId;
  if (!business) throw new Error("Business not found or access denied");
  const actorId = owner ? business.owner.id : member?.userId;
  const role = owner ? "BUSINESS_OWNER" : member?.role;
  if (!actorId || !role) throw new Error("Business not found or access denied");
  return {
    businessId: business.id,
    actorId,
    memberId: member?.id,
    role,
    isAdmin: role === "BUSINESS_OWNER",
  };
}

export type WarehouseActor = Awaited<ReturnType<typeof resolveWarehouseActor>>;

export function warehouseScope(
  actor: WarehouseActor,
  permission: WarehousePermission = "canView",
): Prisma.WarehouseWhereInput {
  return {
    businessId: actor.businessId,
    ...(actor.isAdmin ? {} : {
      grants: { some: { memberId: actor.memberId ?? "", canView: true, [permission]: true } },
    }),
  };
}

export async function requireWarehouse(
  db: WarehouseDb, actor: WarehouseActor, id: string, permission: WarehousePermission = "canView",
) {
  const warehouse = await db.warehouse.findFirst({
    where: { ...warehouseScope(actor, permission), id },
    select: { id: true, name: true, code: true },
  });
  if (!warehouse) throw new Error("Warehouse not found or access denied");
  return warehouse;
}

// Coordinate old read/modify/write stock paths and new warehouse mutations.
export async function lockBusinessStock(tx: Prisma.TransactionClient, businessId: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${"inventory:" + businessId}, 0))`;
}

export function legacyTransactionScope(businessId: string): Prisma.TransactionWhereInput {
  return {
    businessId,
    debitAccount: { businessId },
    creditAccount: { businessId },
    AND: [
      { OR: [{ saleId: null }, { sale: { businessId } }] },
      { OR: [{ purchaseId: null }, { purchase: { businessId } }] },
      { OR: [{ partyId: null }, { party: { businessId } }] },
      { OR: [{ expenseId: null }, { expense: { businessId } }] },
    ],
  };
}
