import { createClient } from "@supabase/supabase-js";
import prisma from "@/prisma/client";
import { nativeAuthInput } from "@/lib/native/contracts";
import { enrollDevice } from "@/lib/native/devices";
import { NativeError, nativeBody, nativeFailure, nativeJson, requireNativeEnabled } from "@/lib/native/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    requireNativeEnabled();
    const input = nativeAuthInput.parse(await nativeBody(request));
    const { auth } = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: (url, options) => fetch(url, { ...options, cache: "no-store", signal: AbortSignal.timeout(10000) }) },
    });
    if (input.step === "send") {
      const { error } = await auth.signInWithOtp({ phone: input.phone, options: { shouldCreateUser: false, channel: "sms" } });
      if (error?.status === 429) throw new NativeError(429, "OTP_LIMIT", "Wait before requesting another code.");
      if (error && (error.name === "AuthRetryableFetchError" || (error.status ?? 0) >= 500)) {
        throw new NativeError(503, "AUTH_UNAVAILABLE", "Sign-in is temporarily unavailable.");
      }
      return nativeJson({ message: "If this phone can sign in, a code will arrive shortly." });
    }
    const { data, error } = await auth.verifyOtp({ phone: input.phone, token: input.code, type: "sms" });
    if (error?.status === 429) throw new NativeError(429, "OTP_LIMIT", "Wait before trying another code.");
    if (error && (error.name === "AuthRetryableFetchError" || (error.status ?? 0) >= 500)) {
      throw new NativeError(503, "AUTH_UNAVAILABLE", "Sign-in is temporarily unavailable.");
    }
    if (!data.user?.id || !data.session || error) throw new NativeError(401, "OTP_INVALID", "The verification code is invalid or expired.");
    try {
      const session = await enrollDevice(prisma, data.user.id, {
        installationId: input.installationId, platform: input.platform, name: input.name,
      });
      return nativeJson(session, 201);
    } finally {
      await auth.signOut({ scope: "local" }).catch(() => undefined);
    }
  } catch (error) { return nativeFailure(error); }
}

