import "server-only";

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { openConnectionSecret, sealConnectionSecret } from "@/lib/connections/credential-vault";
import { ConnectionError, safeConnectionError } from "@/lib/connections/errors";
import { localAccount } from "@/lib/connections/local-provider";
import { providerCredential } from "@/lib/connections/provider";
import { connectionAdmin, enabledAdapter, putConnection, requireConnection, scopesFor } from "@/lib/connections/registry";
import { localTestProviderId } from "@/lib/connections/types";

const challengeSecret = z.object({ state: z.string().regex(/^[A-Za-z0-9_-]{43}$/), verifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/), callbackUrl: z.string().url() });
const callbackInput = z.object({ attemptId: z.string().uuid(), state: challengeSecret.shape.state });
const digest = (value: string) => createHash("sha256").update(value).digest();
const binding = (businessId: string, reference: string) => ({ purpose: "authorization" as const, businessId, reference });
export function beginConnectionAuthorization(input: { provider: string; capability: string; accountHint: string; connectionId?: string }) {
  return connectionAdmin(async (tx, actor, authUserId) => {
    const adapter = enabledAdapter(input.provider);
    if (!adapter.authorization) throw new ConnectionError("INVALID_INPUT");
    const previous = input.connectionId ? await requireConnection(tx, actor.businessId, input.connectionId) : undefined;
    if (previous && (previous.provider !== adapter.id || previous.authMethod !== "DELEGATED" || previous.externalAccountId !== input.accountHint)) {
      throw new ConnectionError("ACCOUNT_MISMATCH");
    }
    const scopes = scopesFor(adapter, input.capability);
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const id = randomUUID();
    const callbackUrl = adapter.authorization.callbackUrl();
    const to = adapter.authorization.start({ attemptId: id, state, codeChallenge: digest(verifier).toString("base64url"),
      callbackUrl, scopes });
    await tx.integrationAuthorization.create({ data: { id, provider: adapter.id, businessId: actor.businessId, initiatedBy: authUserId,
      connectionId: previous?.id, targetGeneration: previous?.generation, accountHint: input.accountHint, scopes, stateHash: digest(state).toString("hex"),
      sealedState: sealConnectionSecret({ state, verifier, callbackUrl }, binding(actor.businessId, id)), expiresAt: new Date(Date.now() + 5 * 60_000) } });
    return { to };
  });
}

async function pending(tx: Prisma.TransactionClient, input: { id: string; provider: string; businessId: string; initiatedBy: string }) {
  const row = await tx.integrationAuthorization.findFirst({ where: input });
  if (!row || row.usedAt || !row.sealedState) throw new ConnectionError("INVALID_STATE");
  if (row.expiresAt.valueOf() <= Date.now()) throw new ConnectionError("EXPIRED_STATE");
  return row;
}

export function localConsent(attemptId: string) {
  return connectionAdmin(async (tx, actor, authUserId) => {
    enabledAdapter(localTestProviderId);
    const row = await pending(tx, { id: attemptId, provider: localTestProviderId, businessId: actor.businessId, initiatedBy: authUserId });
    const { value } = openConnectionSecret(row.sealedState, binding(actor.businessId, row.id), challengeSecret);
    return { attemptId: row.id, state: value.state, account: localAccount.parse(row.accountHint) };
  });
}

export async function finishConnectionAuthorization(provider: string, response: FormData) {
  const input = callbackInput.safeParse({ attemptId: response.get("attemptId"), state: response.get("state") });
  if (!input.success) throw new ConnectionError("INVALID_STATE");
  const outcome = await connectionAdmin(async (tx, actor, authUserId) => {
    const adapter = enabledAdapter(provider);
    if (!adapter.authorization) throw new ConnectionError("INVALID_STATE");
    const row = await pending(tx, { id: input.data.attemptId, provider, businessId: actor.businessId, initiatedBy: authUserId });
    const stored = Buffer.from(row.stateHash, "hex");
    const supplied = digest(input.data.state);
    if (stored.length !== supplied.length || !timingSafeEqual(stored, supplied)) throw new ConnectionError("INVALID_STATE");
    const existing = row.connectionId ? await requireConnection(tx, actor.businessId, row.connectionId) : undefined;
    if (existing && existing.generation !== row.targetGeneration) throw new ConnectionError("STALE_WORK");
    const { value } = openConnectionSecret(row.sealedState, binding(actor.businessId, row.id), challengeSecret);
    if (adapter.authorization.callbackUrl() !== value.callbackUrl) throw new ConnectionError("INVALID_STATE");
    await tx.integrationAuthorization.update({ where: { id: row.id }, data: { usedAt: new Date(), sealedState: Prisma.DbNull } });
    try {
      const credential = providerCredential.parse(await adapter.authorization.finish({ response, accountHint: row.accountHint,
        codeVerifier: value.verifier, callbackUrl: value.callbackUrl, context: { businessId: actor.businessId, scopes: row.scopes } }));
      if (credential.method !== "DELEGATED") throw new ConnectionError("INVALID_CREDENTIAL");
      return { data: await putConnection(tx, actor, { adapter, scopes: row.scopes, credential, existing }), error: null };
    } catch (error) { return { data: null, error: safeConnectionError(error) }; }
  });
  if (outcome.error) throw outcome.error;
  return outcome.data;
}
