import "server-only";
import { createSupabaseClient } from "@/supabase/server";
import { PortalError, portalEmail, type VerifiedIdentity } from "@/lib/customer-portal/access";

export async function portalIdentity(): Promise<VerifiedIdentity | null> {
  const { auth } = await createSupabaseClient();
  const { data: { user }, error } = await auth.getUser();
  if (error || !user?.email || !user.email_confirmed_at) return null;
  return { id: user.id, email: portalEmail(user.email) };
}

export async function requirePortalIdentity() {
  const identity = await portalIdentity();
  if (!identity) throw new PortalError("Sign in with your verified customer email.");
  return identity;
}

