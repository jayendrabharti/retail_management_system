import "server-only";
import type { ExternalTab, Prisma } from "@prisma/client";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { resolveWarehouseActor, type WarehouseActor, type WarehousePermission } from "@/lib/warehouse-access";
import { ExternalTabError, externalTabPolicy, validateExternalDestination } from "@/lib/external-tabs/destination";

type Tx = Prisma.TransactionClient;
const permissions = { VIEW: "canView", RECEIVE: "canReceive", PACK: "canPack", TRANSFER: "canTransfer" } as const satisfies
  Record<string, WarehousePermission>;

export async function resolveTabActor(tx: Tx, identity: Awaited<ReturnType<typeof warehouseIdentity>>) {
  try { return await resolveWarehouseActor(tx, identity.userId, identity.businessId); }
  catch (error) {
    if (error instanceof Error && ["Sign in to access this business", "No business selected", "Business not found or access denied"].includes(error.message)) {
      throw new ExternalTabError("Select an authorized business to access external tabs");
    }
    throw error;
  }
}

async function actorGrants(tx: Tx, actor: WarehouseActor) {
  if (actor.isAdmin || !actor.memberId) return new Map();
  const rows = await tx.warehouseGrant.findMany({
    where: { memberId: actor.memberId, businessId: actor.businessId, canView: true },
    select: { warehouseId: true, canView: true, canReceive: true, canPack: true, canTransfer: true },
  });
  return new Map(rows.map((row) => [row.warehouseId, row]));
}

const activeTabs = (actor: WarehouseActor) => ({ businessId: actor.businessId, enabled: true, removedAt: null });

function canViewTab(tab: ExternalTab, actor: WarehouseActor, grants: Awaited<ReturnType<typeof actorGrants>>) {
  const inAudience = tab.allMembers || tab.roles.includes(actor.role) ||
    (!!actor.memberId && tab.memberIds.includes(actor.memberId));
  if (!inAudience) return false;
  if (!tab.warehouseId || !tab.capability) return !tab.warehouseId && !tab.capability;
  return actor.isAdmin || grants.get(tab.warehouseId)?.[permissions[tab.capability]] === true;
}

function approvedDestination(tab: ExternalTab, policy: ReturnType<typeof externalTabPolicy>) {
  try { return validateExternalDestination(tab.destination, tab.mode, policy); }
  catch (error) {
    if (error instanceof ExternalTabError) return null;
    throw error;
  }
}

export async function listExternalNavigation(actor: WarehouseActor) {
  const [rows, grants] = await Promise.all([
    prisma.externalTab.findMany({ where: activeTabs(actor), orderBy: [{ position: "asc" }, { id: "asc" }] }),
    actorGrants(prisma, actor),
  ]);
  const policy = externalTabPolicy();
  return rows.filter((row) => canViewTab(row, actor, grants) && approvedDestination(row, policy))
    .map(({ id, label, mode }) => ({ id, label, mode }));
}

export async function getAuthorizedExternalTab(id: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null;
  let actor;
  try { actor = await resolveTabActor(prisma, await warehouseIdentity()); }
  catch (error) {
    if (error instanceof ExternalTabError) return null;
    throw error;
  }
  const [tab, grants] = await Promise.all([
    prisma.externalTab.findFirst({ where: { id, ...activeTabs(actor) } }),
    actorGrants(prisma, actor),
  ]);
  if (!tab || !canViewTab(tab, actor, grants)) return null;
  const destination = approvedDestination(tab, externalTabPolicy());
  return destination ? { id, businessId: tab.businessId, label: tab.label, mode: tab.mode, destination } : null;
}
