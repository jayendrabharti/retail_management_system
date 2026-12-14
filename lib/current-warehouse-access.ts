import "server-only";
import { cookies } from "next/headers";
import prisma from "@/prisma/client";
import { createSupabaseClient } from "@/supabase/server";
import { defaultWarehouseId, requireWarehouse, resolveWarehouseActor, type WarehousePermission } from "@/lib/warehouse-access";
import type { Prisma } from "@prisma/client";

export async function warehouseIdentity() {
  const cookieStore = await cookies();
  const { auth } = await createSupabaseClient();
  const { data, error } = await auth.getUser();
  const user = error ? undefined : data.user;
  return {
    userId: user?.id, businessId: cookieStore.get("current_business_id")?.value,
    email: user?.email, emailConfirmedAt: user?.email_confirmed_at,
    authUnavailable: !!error && (error.name === "AuthRetryableFetchError" || (error.status ?? 0) >= 500),
  };
}

export async function currentWarehouseActor(db: Prisma.TransactionClient = prisma) {
  const { userId, businessId } = await warehouseIdentity();
  return resolveWarehouseActor(db, userId, businessId);
}

export async function requireBusinessLedger() {
  const actor = await currentWarehouseActor();
  if (!actor.isAdmin) throw new Error("Business administration is required for the business-wide ledger");
  return actor;
}

export async function requireLegacyWarehouse(permission: WarehousePermission = "canView") {
  const actor = await currentWarehouseActor();
  const warehouseId = defaultWarehouseId(actor.businessId);
  await requireWarehouse(prisma, actor, warehouseId, permission);
  return { ...actor, warehouseId, userId: actor.actorId };
}
