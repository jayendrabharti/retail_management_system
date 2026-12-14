import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import prisma from "@/prisma/client";
import { createSupabaseClient } from "@/supabase/server";
import { enroll, portalEmail, portalOrigin } from "@/lib/customer-portal/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const origin = portalOrigin();
  const code = new URL(request.url).searchParams.get("code");
  let destination = "/portal/sign-in?error=link";
  const store = await cookies();
  const invitation = store.get("seed_portal_enrollment")?.value;
  if (code && code.length <= 200) {
    const { auth } = await createSupabaseClient();
    const { error } = await auth.exchangeCodeForSession(code);
    if (!error) {
      destination = "/portal";
      if (invitation) {
        const { data: { user } } = await auth.getUser();
        destination = "/portal/sign-in?error=invite";
        if (user?.email && user.email_confirmed_at) {
          try {
            const member = await enroll(prisma, invitation, { id: user.id, email: portalEmail(user.email) });
            destination = "/portal?shop=" + encodeURIComponent(member.businessId);
          } catch { /* The invitation was revoked, expired, or verified with a different identity. */ }
        }
      }
    }
  }
  const response = NextResponse.redirect(origin + destination);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.cookies.set("seed_portal_enrollment", "", { path: "/portal", maxAge: 0, httpOnly: true,
    secure: origin.startsWith("https:"), sameSite: "lax" });
  return response;
}

