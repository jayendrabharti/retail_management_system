import "server-only";

import type { Prisma } from "@prisma/client";
import { resolveWarehouseActor, requireWarehouse } from "@/lib/warehouse-access";
import { isolatedFixturesEnabled } from "@/lib/fixture-environment";

export class ChannelError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export async function channelAdministrator(tx: Prisma.TransactionClient, businessId: string, userId?: string) {
  let actor;
  try { actor = await resolveWarehouseActor(tx, userId, businessId); }
  catch (error) {
    if (error instanceof Error && !error.name.startsWith("Prisma")) {
      throw new ChannelError("ACCESS", "Select a business you administer");
    }
    throw error;
  }
  if (!actor.isAdmin) throw new ChannelError("ACCESS", "Only a business administrator can manage channels");
  return actor;
}

export async function managedChannel(tx: Prisma.TransactionClient, businessId: string, id: string) {
  const channel = await tx.salesChannel.findUnique({
    where: { id_businessId: { id, businessId } }, include: {
      queue: true, shopifySync: true, connection: { select: { id: true, status: true, provider: true, generation: true } },
    },
  });
  if (!channel || (channel.connectionId && (channel.connection?.provider !== "shopify" ||
      channel.shopifySync?.connectionId !== channel.connectionId))) throw new ChannelError("ACCESS", "Channel not found or access denied");
  return channel;
}

export async function fixtureChannel(tx: Prisma.TransactionClient, businessId: string, id: string) {
  requireFixtureChannel();
  const channel = await managedChannel(tx, businessId, id);
  if (channel.connectionId) throw new ChannelError("ACCESS", "Fixture channel not found or access denied");
  return channel;
}

export function requireFixtureChannel() {
  if (!isolatedFixturesEnabled()) throw new ChannelError("FIXTURE_DISABLED", "Fixture channels are available only in the isolated workspace");
}

export async function channelWarehouse(tx: Prisma.TransactionClient, actor: Awaited<ReturnType<typeof channelAdministrator>>, id: string) {
  try { return await requireWarehouse(tx, actor, id, "canPack"); }
  catch (error) {
    if (error instanceof Error && error.message === "Warehouse not found or access denied") {
      throw new ChannelError("WAREHOUSE", "Warehouse not found or access denied");
    }
    throw error;
  }
}
