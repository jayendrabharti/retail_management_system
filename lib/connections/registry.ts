import "server-only";

import { Prisma } from "@prisma/client";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { resolveWarehouseActor, type WarehouseActor } from "@/lib/warehouse-access";
import { canUseCredentialVault, openConnectionSecret, sealConnectionSecret } from "@/lib/connections/credential-vault";
import { ConnectionError, diagnosticText, safeConnectionError } from "@/lib/connections/errors";
import { localTestAdapter } from "@/lib/connections/local-provider";
import { shopifyAdapter } from "@/lib/shopify/client";
import { providerCredential, type ProviderAccount, type ProviderAdapter, type ProviderCredential } from "@/lib/connections/provider";
import type { ConnectionSummary } from "@/lib/connections/types";

type Tx = Prisma.TransactionClient;
const adapters = new Map<string, ProviderAdapter>([localTestAdapter, shopifyAdapter].map((adapter) => [adapter.id, adapter]));
const refreshWindow = 15_000;

export const connectionSelect = {
  id: true, provider: true, externalAccountId: true, accountLabel: true, authMethod: true, scopes: true, status: true,
  expiresAt: true, health: true, lastCheckedAt: true, lastErrorCode: true, credential: { select: { erasedAt: true } },
} satisfies Prisma.IntegrationConnectionSelect;

export function connectionSummary(row: Prisma.IntegrationConnectionGetPayload<{ select: typeof connectionSelect }>): ConnectionSummary {
  return { id: row.id, provider: row.provider, externalAccountId: row.externalAccountId, accountLabel: row.accountLabel,
    authMethod: row.authMethod, scopes: row.scopes, status: row.status, health: row.health,
    expiresAt: row.expiresAt?.toISOString() ?? null, lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    lastError: diagnosticText(row.lastErrorCode), hasCredential: !!row.credential && !row.credential.erasedAt };
}

export function providerOptions() {
  const vaultReady = canUseCredentialVault();
  return [...adapters.values()].map((adapter) => ({ id: adapter.id, label: adapter.label, enabled: adapter.enabled() && vaultReady,
    allowsApiKey: adapter.allowsApiKey, allowsAuthorization: !!adapter.authorization }));
}

export function enabledAdapter(provider: string) {
  const adapter = adapters.get(provider);
  if (!adapter?.enabled() || !canUseCredentialVault()) throw new ConnectionError("NOT_CONFIGURED");
  return adapter;
}

export async function connectionTransaction<T>(businessId: string, work: (tx: Tx) => Promise<T>) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'connections:' + businessId}, 0))`;
    return work(tx);
  }, { maxWait: 8000, timeout: 20000 });
}

export async function connectionAdmin<T>(work: (tx: Tx, actor: WarehouseActor, authUserId: string) => Promise<T>) {
  const { userId, businessId } = await warehouseIdentity();
  if (!businessId || !userId) throw new ConnectionError("ACCESS_DENIED");
  return connectionTransaction(businessId, async (tx) => {
    const actor = await resolveWarehouseActor(tx, userId, businessId).catch(() => null);
    if (!actor?.isAdmin) throw new ConnectionError("ACCESS_DENIED");
    return work(tx, actor, userId);
  });
}

export async function requireConnection(tx: Tx, businessId: string, id: string) {
  const row = await tx.integrationConnection.findUnique({ where: { id_businessId: { id, businessId }, business: { isActive: true } },
    include: { credential: true } });
  if (!row) throw new ConnectionError("NOT_FOUND");
  return row;
}
type ConnectionRow = Awaited<ReturnType<typeof requireConnection>>;

export function scopesFor(adapter: ProviderAdapter, capability: string) {
  const scopes = adapter.scopesFor(capability);
  if (!scopes) throw new ConnectionError("SCOPE_MISMATCH");
  return [...new Set(scopes)].sort();
}

function inspectAccount(account: ProviderAccount, scopes: readonly string[], expectedId?: string) {
  if (!account.id || account.id.length > 160 || !account.label || account.label.length > 160 ||
      (account.expiresAt && !Number.isFinite(account.expiresAt.valueOf()))) throw new ConnectionError("TEMPORARY");
  if (expectedId && expectedId !== account.id) throw new ConnectionError("ACCOUNT_MISMATCH");
  if (JSON.stringify([...new Set(account.scopes)].sort()) !== JSON.stringify([...scopes].sort())) throw new ConnectionError("SCOPE_MISMATCH");
  if (account.expiresAt && account.expiresAt.valueOf() <= Date.now()) throw new ConnectionError("EXPIRED");
  return account;
}

const binding = (businessId: string, reference: string) => ({ purpose: "credential" as const, businessId, reference });

async function storeCredential(tx: Tx, businessId: string, connectionId: string, credential: ProviderCredential) {
  const sealed = sealConnectionSecret(credential, binding(businessId, connectionId));
  const key = { connectionId, businessId };
  await tx.integrationCredential.upsert({ where: { connectionId_businessId: key }, create: { ...key, sealed },
    update: { sealed, erasedAt: null, version: { increment: 1 } } });
}

export async function putConnection(tx: Tx, actor: WarehouseActor, input: {
  adapter: ProviderAdapter; scopes: string[]; credential: ProviderCredential; existing?: ConnectionRow;
}) {
  const { adapter, scopes, credential, existing } = input;
  const { businessId } = actor;
  if (existing && (existing.provider !== adapter.id || existing.authMethod !== credential.method)) throw new ConnectionError("ACCOUNT_MISMATCH");
  const account = inspectAccount(await adapter.inspect(credential, { businessId, scopes }), scopes, existing?.externalAccountId);
  const previous = existing ?? await tx.integrationConnection.findUnique({ where: { businessId_provider_externalAccountId: {
    businessId, provider: adapter.id, externalAccountId: account.id,
  } }, include: { credential: true } });
  if (previous?.status === "ACTIVE" && credential.method === "API_KEY" && previous.credential?.sealed && previous.authMethod === "API_KEY") {
    try {
      const current = openConnectionSecret(previous.credential.sealed, binding(businessId, previous.id), providerCredential);
      if (current.value.method === "API_KEY" && current.value.apiKey === credential.apiKey && !current.needsRotation && previous.health === "HEALTHY") {
        return { id: previous.id, applied: false };
      }
    } catch { /* Explicitly supplied credentials can recover a row whose previous key is unavailable. */ }
  }
  if (previous && !existing) throw new ConnectionError("ALREADY_CONNECTED");
  const checked = { expiresAt: account.expiresAt, lastCheckedAt: new Date(), health: "HEALTHY" as const, lastErrorCode: null };
  const status = { accountLabel: account.label, scopes, status: "ACTIVE" as const, connectedBy: actor.actorId, ...checked };
  const row = existing ? await tx.integrationConnection.update({ where: { id: existing.id }, data: { ...status, generation: { increment: 1 } } })
    : await tx.integrationConnection.create({ data: { ...status, businessId, provider: adapter.id, externalAccountId: account.id, authMethod: credential.method } });
  await storeCredential(tx, businessId, row.id, credential);
  return { id: row.id, applied: true };
}

function requireActive(row: ConnectionRow) {
  if (row.status === "PAUSED") throw new ConnectionError("PAUSED");
  if (row.status === "DISCONNECTED") throw new ConnectionError("DISCONNECTED");
  if (row.status === "AUTH_REQUIRED") throw new ConnectionError("RECONNECT");
}

async function authorizedCredential(tx: Tx, row: ConnectionRow, adapter: ProviderAdapter) {
  if (!row.credential?.sealed || row.credential.erasedAt) throw new ConnectionError("INVALID_CREDENTIAL");
  const { value, needsRotation } = openConnectionSecret(row.credential.sealed, binding(row.businessId, row.id), providerCredential);
  if (value.method !== row.authMethod) throw new ConnectionError("INVALID_CREDENTIAL");
  const context = { businessId: row.businessId, scopes: row.scopes };
  const expiry = row.expiresAt?.valueOf() ?? Infinity;
  let credential = value;
  if (expiry <= Date.now() + refreshWindow && adapter.renew) {
    credential = providerCredential.parse(await adapter.renew(value, context));
    if (credential.method !== value.method) throw new ConnectionError("INVALID_CREDENTIAL");
  } else if (value.method === "DELEGATED" && expiry <= Date.now() + refreshWindow && value.refreshToken && adapter.authorization) {
    credential = providerCredential.parse(await adapter.authorization.refresh(value, context));
    if (credential.method !== value.method) throw new ConnectionError("INVALID_CREDENTIAL");
  } else if (expiry <= Date.now()) throw new ConnectionError("EXPIRED");
  const account = inspectAccount(await adapter.inspect(credential, context), row.scopes, row.externalAccountId);
  if (credential !== value || needsRotation) await storeCredential(tx, row.businessId, row.id, credential);
  await tx.integrationConnection.update({ where: { id: row.id }, data: {
    expiresAt: account.expiresAt, health: "HEALTHY", lastCheckedAt: new Date(), lastErrorCode: null,
  } });
  return credential;
}

async function checkedWork<T>(tx: Tx, row: ConnectionRow, work: (provider: ProviderAdapter, credential: ProviderCredential) => Promise<T>) {
  requireActive(row);
  try {
    const adapter = enabledAdapter(row.provider);
    const credential = await authorizedCredential(tx, row, adapter);
    return { data: await work(adapter, credential), error: null } as const;
  } catch (error) {
    const safe = safeConnectionError(error);
    const requiresReconnect = ["INVALID_CREDENTIAL", "EXPIRED", "SCOPE_MISMATCH", "ACCOUNT_MISMATCH"].includes(safe.code);
    await tx.integrationConnection.update({ where: { id: row.id }, data: { lastCheckedAt: new Date(), health: "FAILED", lastErrorCode: safe.code,
      ...(requiresReconnect ? { status: "AUTH_REQUIRED", generation: { increment: 1 } } : {}) } });
    return { data: null, error: safe } as const;
  }
}

export async function testStoredConnection(tx: Tx, businessId: string, connectionId: string) {
  const row = await requireConnection(tx, businessId, connectionId);
  return checkedWork(tx, row, async () => ({ id: row.id }));
}

export async function changeConnectionStatus(tx: Tx, businessId: string, id: string, change: "pause" | "resume" | "disconnect") {
  const row = await requireConnection(tx, businessId, id);
  if (change === "disconnect") {
    if (row.status === "DISCONNECTED") return { id, applied: false };
    if (row.credential) await tx.integrationCredential.update({ where: { id: row.credential.id }, data: {
      sealed: Prisma.DbNull, erasedAt: new Date(), version: { increment: 1 },
    } });
    await tx.integrationConnection.update({ where: { id }, data: { status: "DISCONNECTED", expiresAt: null,
      generation: { increment: 1 }, health: "UNCHECKED", lastErrorCode: null } });
    return { id, applied: true };
  }
  const requested = change === "pause" ? "PAUSED" : "ACTIVE";
  if (row.status === requested) return { id, applied: false };
  if (change === "pause") requireActive(row);
  else if (row.status !== "PAUSED") throw new ConnectionError("RECONNECT");
  await tx.integrationConnection.update({ where: { id }, data: { status: requested, generation: { increment: 1 } } });
  return { id, applied: true };
}

export type ConnectionWorkReference = { businessId: string; connectionId: string; capability: string; generation: number };

function requireCapability(row: ConnectionRow, capability: string) {
  const required = scopesFor(enabledAdapter(row.provider), capability);
  if (!required.every((scope) => row.scopes.includes(scope))) throw new ConnectionError("SCOPE_MISMATCH");
}

// The enqueueing service provides its already authorized business ID. Job data contains no credential.
export async function captureConnectionWork(input: Omit<ConnectionWorkReference, "generation">): Promise<ConnectionWorkReference> {
  return connectionTransaction(input.businessId, async (tx) => {
    const row = await requireConnection(tx, input.businessId, input.connectionId);
    requireActive(row);
    requireCapability(row, input.capability);
    return { ...input, generation: row.generation };
  });
}

// Execute one bounded provider operation here. A job must resolve credentials immediately before its provider call.
export async function runConnectionWork<T>(reference: ConnectionWorkReference,
  execute: (provider: ProviderAdapter, credential: ProviderCredential) => Promise<T>) {
  const result = await connectionTransaction(reference.businessId, async (tx) => {
    const row = await requireConnection(tx, reference.businessId, reference.connectionId);
    requireActive(row);
    if (row.generation !== reference.generation) throw new ConnectionError("STALE_WORK");
    requireCapability(row, reference.capability);
    return checkedWork(tx, row, execute);
  });
  if (result.error) throw result.error;
  return result.data;
}
