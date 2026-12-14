import "server-only";
import { z } from "zod";

export class NativeError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export function nativeJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff", "X-API-Version": "1" } });
}
export function nativeFailure(error: unknown) {
  if (error instanceof NativeError) return nativeJson({ code: error.code, error: error.message }, error.status);
  if (error instanceof z.ZodError) return nativeJson({ code: "INVALID_REQUEST", error: error.issues[0].message }, 400);
  console.error("Native API request failed", error instanceof Error ? error.name : "Unknown error");
  return nativeJson({ code: "UNAVAILABLE", error: "The server could not confirm the request. Try again." }, 503);
}

export function requireNativeEnabled() {
  if (process.env.SEED_NATIVE_ENABLED === "0") throw new NativeError(503, "NATIVE_PAUSED", "Native access is paused.");
}

export async function nativeBody(request: Request) {
  if (!request.body || !/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw new NativeError(400, "INVALID_REQUEST", "Submit a JSON request.");
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, total))) as unknown;
      total += value.byteLength;
      if (total > 16000) { await reader.cancel(); break; }
      chunks.push(value);
    }
  } catch { /* Invalid or incomplete bodies get the same bounded error. */ }
  throw new NativeError(400, "INVALID_REQUEST", "The JSON request is invalid or too large.");
}

