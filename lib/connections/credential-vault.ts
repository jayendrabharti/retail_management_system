import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { ConnectionError } from "@/lib/connections/errors";
import { decodeConnectionKey } from "./fixture-credential.mjs";

const keyName = /^[a-zA-Z0-9._-]{1,40}$/;
const sealedValue = z.object({ format: z.literal(1), keyId: z.string().regex(keyName), iv: z.string(), tag: z.string(), ciphertext: z.string() });
type Binding = { purpose: "credential" | "authorization" | "webhook-signing"; businessId: string; reference: string };

function keyring() {
  try {
    const entries = z.record(z.string(), z.string()).parse(JSON.parse(process.env.SEED_CONNECTION_KEYS ?? "{}"));
    const active = process.env.SEED_CONNECTION_ACTIVE_KEY;
    const keys = new Map(Object.entries(entries).map(([id, value]) => [id, decodeConnectionKey(value)]));
    if (!active || !keyName.test(active) || !keys.get(active) || [...keys].some(([id, key]) => !keyName.test(id) || !key)) throw new Error();
    return { active, keys };
  } catch { throw new ConnectionError("NOT_CONFIGURED"); }
}

const additionalData = (binding: Binding, keyId: string) => Buffer.from(JSON.stringify([1, binding.purpose, binding.businessId, binding.reference, keyId]));

export function canUseCredentialVault() {
  try { keyring(); return true; } catch { return false; }
}

export function sealConnectionSecret(value: object, binding: Binding) {
  const { active, keys } = keyring();
  const key = keys.get(active)!;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(additionalData(binding, active));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return { format: 1, keyId: active, iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), ciphertext: ciphertext.toString("base64url") };
}

export function openConnectionSecret<T>(value: unknown, binding: Binding, schema: z.ZodType<T>) {
  try {
    const { active, keys } = keyring();
    const sealed = sealedValue.parse(value);
    const key = keys.get(sealed.keyId);
    if (!key) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64url"), { authTagLength: 16 });
    decipher.setAAD(additionalData(binding, sealed.keyId));
    decipher.setAuthTag(Buffer.from(sealed.tag, "base64url"));
    const plain = Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "base64url")), decipher.final()]);
    return { value: schema.parse(JSON.parse(plain.toString("utf8"))), needsRotation: sealed.keyId !== active };
  } catch { throw new ConnectionError("NOT_CONFIGURED"); }
}
