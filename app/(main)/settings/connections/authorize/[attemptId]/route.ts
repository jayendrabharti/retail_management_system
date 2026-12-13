import { localConsent } from "@/lib/connections/authorization";
import { safeConnectionError } from "@/lib/connections/errors";
import { connectionOrigin } from "@/lib/connections/local-provider";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const privateHeaders = { "Cache-Control": "private, no-store", "Referrer-Policy": "same-origin", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" };

export async function GET(request: Request, context: { params: Promise<{ attemptId: string }> }) {
  try {
    const { attemptId } = await context.params;
    if (!/^[0-9a-f-]{36}$/i.test(attemptId) || request.headers.get("host") !== new URL(connectionOrigin()).host) {
      return new Response("Authorization unavailable", { status: 400, headers: privateHeaders });
    }
    const data = await localConsent(attemptId);
    // These values are validated UUID, account slug, and base64url state. No provider credential is present.
    return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Authorize local test connection</title><style>body{font:1rem/1.5 system-ui;max-width:36rem;margin:3rem auto;padding:0 1rem}button{padding:.6rem 1rem}</style></head>
      <body><main><h1>Authorize local test connection</h1><p>Allow read-only fixture access for <strong>${data.account}</strong>.</p>
      <p>This authorization stays in the local test adapter.</p>
      <form method="post" action="/settings/connections/callback/local-test">
      <input type="hidden" name="attemptId" value="${data.attemptId}"><input type="hidden" name="state" value="${data.state}">
      <button type="submit" name="approve" value="1">Approve local access</button> <a href="/settings/connections">Cancel</a></form></main></body></html>`, {
      headers: { ...privateHeaders, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" },
    });
  } catch (error) {
    const safe = safeConnectionError(error);
    return new Response(safe.message, { status: safe.code === "ACCESS_DENIED" ? 403 : 400, headers: privateHeaders });
  }
}
