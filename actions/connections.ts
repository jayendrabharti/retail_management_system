"use server";

import { z } from "zod";
import { beginConnectionAuthorization } from "@/lib/connections/authorization";
import { ConnectionError, safeConnectionError } from "@/lib/connections/errors";
import { localAccount } from "@/lib/connections/local-provider";
import { changeConnectionStatus, connectionAdmin, connectionSelect, connectionSummary, enabledAdapter, providerOptions,
  putConnection, requireConnection, scopesFor, testStoredConnection } from "@/lib/connections/registry";
import { localTestProviderId } from "@/lib/connections/types";
import { exchangeShopifyCredential, shopDomain } from "@/lib/shopify/client";

const id = z.string().uuid();
const target = z.object({ provider: z.literal(localTestProviderId), connectionId: id.optional() });
const api = target.extend({ apiKey: z.string().trim().min(1).max(4096) });
const authorize = target.extend({ accountHint: localAccount });
const status = z.object({ connectionId: id, change: z.enum(["pause", "resume", "disconnect"]) });

async function result<T>(work: () => Promise<T>) {
  try { return { data: await work(), error: null, code: null }; }
  catch (error) {
    const safe = error instanceof z.ZodError ? new ConnectionError("INVALID_INPUT") : safeConnectionError(error);
    return { data: null, error: safe.message, code: safe.code };
  }
}

export async function connectShopifyAction(input: { shop: string; connectionId?: string }) {
  return result(() => connectionAdmin(async (tx, actor) => {
    const data = z.object({ shop: shopDomain, connectionId: id.optional() }).parse(input);
    const adapter = enabledAdapter("shopify");
    const existing = data.connectionId ? await requireConnection(tx, actor.businessId, data.connectionId) : undefined;
    if (existing && existing.provider !== adapter.id) throw new ConnectionError("ACCOUNT_MISMATCH");
    const credential = await exchangeShopifyCredential(actor.businessId, data.shop);
    return putConnection(tx, actor, { adapter, credential, scopes: scopesFor(adapter, "shopify:connect"), existing });
  }));
}

export async function getConnectionsAction() {
  return result(() => connectionAdmin(async (tx, actor) => {
    const rows = await tx.integrationConnection.findMany({ where: { businessId: actor.businessId },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }], select: connectionSelect });
    return { businessId: actor.businessId, connections: rows.map(connectionSummary), providers: providerOptions() };
  }));
}

export async function saveApiConnectionAction(input: z.input<typeof api>) {
  return result(async () => {
    const data = api.parse(input);
    return connectionAdmin(async (tx, actor) => {
      const existing = data.connectionId ? await requireConnection(tx, actor.businessId, data.connectionId) : undefined;
      const adapter = enabledAdapter(data.provider);
      if (!adapter.allowsApiKey) throw new ConnectionError("INVALID_INPUT");
      return putConnection(tx, actor, { adapter, existing, scopes: scopesFor(adapter, "fixture.read"), credential: { method: "API_KEY", apiKey: data.apiKey } });
    });
  });
}

export async function beginAuthorizationAction(input: z.input<typeof authorize>) {
  return result(() => beginConnectionAuthorization({ ...authorize.parse(input), capability: "fixture.read" }));
}

export async function testConnectionAction(connectionId: string) {
  return result(async () => {
    const parsed = id.parse(connectionId);
    const outcome = await connectionAdmin((tx, actor) => testStoredConnection(tx, actor.businessId, parsed));
    if (outcome.error) throw outcome.error;
    return outcome.data;
  });
}

export async function changeConnectionStatusAction(input: z.input<typeof status>) {
  return result(async () => {
    const data = status.parse(input);
    return connectionAdmin((tx, actor) => changeConnectionStatus(tx, actor.businessId, data.connectionId, data.change));
  });
}
