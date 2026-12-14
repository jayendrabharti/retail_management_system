import { finishConnectionAuthorization } from "@/lib/connections/authorization";
import { ConnectionError, safeConnectionError } from "@/lib/connections/errors";
import { connectionOrigin } from "@/lib/connections/local-provider";
import { localTestProviderId } from "@/lib/connections/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" };

export async function POST(request: Request, context: { params: Promise<{ provider: string }> }) {
  try {
    const { provider } = await context.params;
    const origin = connectionOrigin();
    if (provider !== localTestProviderId || request.headers.get("host") !== new URL(origin).host || request.headers.get("origin") !== origin) {
      throw new ConnectionError("INVALID_STATE");
    }
    if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) throw new ConnectionError("INVALID_STATE");
    await finishConnectionAuthorization(provider, await request.formData());
    return new Response(null, { status: 303, headers: { ...headers, Location: `${origin}/settings/connections?authorization=connected` } });
  } catch (error) {
    const safe = safeConnectionError(error);
    return new Response(safe.message, { status: safe.code === "ACCESS_DENIED" ? 403 : 400, headers });
  }
}
