import "server-only";

import { z } from "zod";
import { ConnectionError } from "@/lib/connections/errors";
import { isolatedFixturesEnabled } from "@/lib/fixture-environment";
import type { ProviderAdapter } from "@/lib/connections/provider";
import { localTestProviderId, localTestProviderName } from "@/lib/connections/types";
import { decodeConnectionKey, mintFixtureCredential, readFixtureCredential } from "./fixture-credential.mjs";

export const localAccount = z.string().trim().regex(/^[a-z][a-z0-9-]{2,39}$/);
const fixtureClaims = z.object({
  kind: z.enum(["api", "access", "refresh"]), account: localAccount, businessId: z.string().min(1).max(160), expiresAt: z.number().int().positive(),
});
const scopes = ["fixture:read"] as const;

export function connectionOrigin() {
  try {
    const url = new URL(process.env.SEED_CONNECTION_ORIGIN ?? "");
    if (!/^https?:$/.test(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
        url.origin !== process.env.SEED_CONNECTION_ORIGIN) throw new Error();
    return url.origin;
  } catch { throw new ConnectionError("NOT_CONFIGURED"); }
}

function signingKey() {
  const key = decodeConnectionKey(process.env.SEED_LOCAL_CONNECTION_SIGNING_KEY);
  if (process.env.SEED_LOCAL_TEST_CONNECTIONS !== "1" || !isolatedFixturesEnabled() || !key) {
    throw new ConnectionError("NOT_CONFIGURED");
  }
  return key;
}

function verifyToken(token: string | undefined, kind: "api" | "access" | "refresh", businessId: string) {
  const claims = fixtureClaims.safeParse(token ? readFixtureCredential(signingKey(), token) : null);
  if (!claims.success || claims.data.kind !== kind || claims.data.businessId !== businessId) throw new ConnectionError("INVALID_CREDENTIAL");
  if (claims.data.expiresAt <= Date.now()) throw new ConnectionError("EXPIRED");
  return claims.data;
}

function issueLocalSession(businessId: string, account: string) {
  const key = signingKey();
  const now = Date.now();
  return { method: "DELEGATED" as const,
    accessToken: mintFixtureCredential(key, { businessId, account, kind: "access", expiresAt: now + 120_000 }),
    refreshToken: mintFixtureCredential(key, { businessId, account, kind: "refresh", expiresAt: now + 30 * 60_000 }) };
}

export const localTestAdapter: ProviderAdapter = {
  id: localTestProviderId, label: localTestProviderName, allowsApiKey: true,
  enabled() { try { signingKey(); connectionOrigin(); return true; } catch { return false; } },
  scopesFor: (capability) => capability === "fixture.read" ? scopes : undefined,
  async inspect(credential, { businessId }) {
    const token = credential.method === "API_KEY" ? verifyToken(credential.apiKey, "api", businessId) : verifyToken(credential.accessToken, "access", businessId);
    return { id: token.account, label: token.account, scopes, expiresAt: new Date(token.expiresAt) };
  },
  authorization: {
    callbackUrl: () => `${connectionOrigin()}/settings/connections/callback/${localTestProviderId}`,
    start: ({ attemptId }) => `/settings/connections/authorize/${attemptId}`,
    async finish({ response, accountHint, context }) {
      if (response.get("approve") !== "1") throw new ConnectionError("INVALID_STATE");
      return issueLocalSession(context.businessId, localAccount.parse(accountHint));
    },
    async refresh(credential, context) {
      const token = verifyToken(credential.refreshToken, "refresh", context.businessId);
      return issueLocalSession(context.businessId, token.account);
    },
  },
};
