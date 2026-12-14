import { NextResponse } from "next/server";
import { createSupabaseClient } from "@/supabase/server";

export async function GET(request: Request) {
  const { auth } = await createSupabaseClient();
  const code = new URL(request.url).searchParams.get("code");
  let location = "/unauthorized";

  if (code && code.length <= 200) {
    const { error } = await auth.exchangeCodeForSession(code);
    if (!error) location = "/dashboard";
  }

  if (location === "/unauthorized") {
    const { data: { user }, error } = await auth.getUser();
    if (!error && user) location = "/account_settings";
  }

  return new NextResponse(null, {
    status: 303,
    headers: { Location: location, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
  });
}
