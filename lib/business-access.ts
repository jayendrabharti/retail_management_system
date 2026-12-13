import type { PrismaClient, UserRole } from "@prisma/client";

export type InventoryCapability = "inventory:read" | "inventory:write";
type AccessDatabase = Pick<PrismaClient, "business">;

export async function resolveBusinessAccess(
  db: AccessDatabase,
  authUserId: string | undefined,
  businessId: string | undefined,
  capability: InventoryCapability,
) {
  if (!authUserId) throw new Error("Sign in to access this business");
  if (!businessId) throw new Error("No business selected");

  const identity = { userId: authUserId, isActive: true };
  const membership = { isActive: true, user: identity };
  const business = await db.business.findFirst({
    where: {
      id: businessId,
      isActive: true,
      OR: [{ owner: identity }, { users: { some: membership } }],
    },
    select: {
      id: true,
      owner: { select: { id: true, userId: true } },
      users: {
        where: membership,
        select: { role: true, userId: true },
        take: 1,
      },
    },
  });
  if (!business) throw new Error("Business not found or access denied");

  const member = business.users[0];
  const isOwner = business.owner.userId === authUserId;
  if (!isOwner && !member) throw new Error("Business not found or access denied");
  const role: UserRole = isOwner ? "BUSINESS_OWNER" : member.role;
  if (capability === "inventory:write" && !["BUSINESS_OWNER", "MANAGER"].includes(role)) {
    throw new Error("You do not have permission to change inventory");
  }
  return { businessId: business.id, userId: isOwner ? business.owner.id : member.userId };
}
