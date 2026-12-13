import "server-only";
import { cookies } from "next/headers";
import prisma from "@/prisma/client";
import { createSupabaseClient } from "@/supabase/server";
import { resolveBusinessAccess, type InventoryCapability } from "./business-access";

export async function requireBusinessCapability(capability: InventoryCapability) {
  const cookieStore = await cookies();
  const { auth } = await createSupabaseClient();
  const { data, error } = await auth.getUser();
  return resolveBusinessAccess(
    prisma,
    error ? undefined : data.user?.id,
    cookieStore.get("current_business_id")?.value,
    capability,
  );
}
