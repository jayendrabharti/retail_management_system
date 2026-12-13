"use server";

import { setCurrentBusinessId } from "@/actions/businesses";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { resolveWarehouseActor } from "@/lib/warehouse-access";
import { stationId } from "@/lib/staff-warehouse/contracts";
import prisma from "@/prisma/client";

export async function selectStaffBusiness(id: string) {
  const parsed = stationId.safeParse(id);
  if (!parsed.success) return { error: "Choose a business." };
  try {
    const identity = await warehouseIdentity();
    await resolveWarehouseActor(prisma, identity.userId, parsed.data);
    await setCurrentBusinessId({ id: parsed.data });
    return { error: null };
  } catch {
    return { error: "Business selection failed. Sign in and check your access." };
  }
}

