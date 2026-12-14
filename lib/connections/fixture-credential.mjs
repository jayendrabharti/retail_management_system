import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/** @param {unknown} value */
export function decodeConnectionKey(value) {
  if (typeof value !== "string") return null;
  const key = Buffer.from(value, "base64");
  return key.length === 32 && key.toString("base64") === value ? key : null;
}

/** @param {Buffer} key @param {string} body */
function signature(key, body) {
  return createHmac("sha256", key).update("seed-local-fixture:v1:").update(body).digest();
}

/** @param {Buffer} key @param {{ kind: 'api' | 'access' | 'refresh', businessId: string, account: string, expiresAt: number }} input */
export function mintFixtureCredential(key, input) {
  const body = Buffer.from(JSON.stringify({ ...input, nonce: randomUUID() }), "utf8").toString("base64url");
  return `seed-local-v1.${body}.${signature(key, body).toString("base64url")}`;
}

/** @param {Buffer} key @param {string} token @returns {unknown} */
export function readFixtureCredential(key, token) {
  const match = /^seed-local-v1\.([A-Za-z0-9_-]{1,3000})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const [, body, encoded] = match;
  const supplied = Buffer.from(encoded, "base64url");
  if (supplied.length !== 32 || supplied.toString("base64url") !== encoded || !timingSafeEqual(signature(key, body), supplied)) return null;
  try { return JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
}
