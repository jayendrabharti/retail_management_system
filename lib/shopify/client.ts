import "server-only";

import { z } from "zod";
import { ConnectionError } from "@/lib/connections/errors";
import type { ProviderAdapter, ProviderCredential } from "@/lib/connections/provider";

export const SHOPIFY_VERSION = "2026-10";
export const SHOPIFY_SCOPES = ["read_orders", "read_products", "read_locations", "write_inventory", "write_merchant_managed_fulfillment_orders"] as const;
export const shopDomain = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,61}\.myshopify\.com$/);
export const gid = (type: string) => z.string().regex(new RegExp("^gid://shopify/" + type + "/[1-9][0-9]{0,30}$"));
const bindings = z.record(z.string(), z.array(shopDomain).min(1));
type ShopifyCredential = Extract<ProviderCredential, { method: "DELEGATED" }>;

function configured() {
  const id = process.env.SEED_SHOPIFY_CLIENT_ID;
  const secret = process.env.SEED_SHOPIFY_CLIENT_SECRET;
  if (!id || !secret) throw new ConnectionError("NOT_CONFIGURED");
  const parsed = bindings.safeParse(JSON.parse(process.env.SEED_SHOPIFY_SHOPS ?? "{}"));
  if (!parsed.success) throw new ConnectionError("NOT_CONFIGURED");
  const shops = Object.values(parsed.data).flat();
  if (!shops.length || new Set(shops).size !== shops.length) throw new ConnectionError("NOT_CONFIGURED");
  return { id, secret, shops: parsed.data };
}

function requireShop(businessId: string, hostname: string) {
  const config = configured();
  const shop = shopDomain.safeParse(hostname);
  if (!shop.success || !Object.hasOwn(config.shops, businessId) || !config.shops[businessId].includes(shop.data)) {
    throw new ConnectionError("ACCESS_DENIED");
  }
  return { ...config, shop: shop.data };
}

export class ShopifyError extends ConnectionError {
  constructor(code: ConstructorParameters<typeof ConnectionError>[0], readonly retryAfterMs?: number) { super(code); }
}

async function request(hostname: string, path: string, body: string, headers: Record<string, string>) {
  let response: Response;
  try {
    response = await fetch("https://" + hostname + path, {
      method: "POST", body, headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(3500),
    });
  } catch { throw new ShopifyError("TEMPORARY"); }
  if (response.status === 429) {
    const raw = response.headers.get("retry-after");
    const seconds = raw && Number.isFinite(Number(raw)) ? Number(raw) * 1000 : raw ? Date.parse(raw) - Date.now() : 0;
    throw new ShopifyError("RATE_LIMITED", Math.min(3600000, Math.max(1000, seconds || 2000)));
  }
  if ([400, 401, 403].includes(response.status) && path.endsWith("access_token")) throw new ShopifyError("INVALID_CREDENTIAL");
  if (response.status === 401) throw new ShopifyError("INVALID_CREDENTIAL");
  if (response.status === 403) throw new ShopifyError("SCOPE_MISMATCH");
  if (!response.ok) throw new ShopifyError(response.status >= 500 || response.status === 408 ? "TEMPORARY" : "SHOPIFY_RESPONSE");
  const version = response.headers.get("x-shopify-api-version");
  if (version && version !== SHOPIFY_VERSION && !path.endsWith("access_token")) throw new ShopifyError("SHOPIFY_VERSION");
  try { return await response.json() as unknown; }
  catch { throw new ShopifyError("SHOPIFY_RESPONSE"); }
}

export async function exchangeShopifyCredential(businessId: string, hostname: string): Promise<ShopifyCredential> {
  const { id, secret, shop } = requireShop(businessId, hostname);
  const body = new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret });
  const response = z.object({ access_token: z.string().min(1).max(8192), scope: z.string(), expires_in: z.number().int().positive().max(86400) })
    .safeParse(await request(shop, "/admin/oauth/access_token", body.toString(), { "Content-Type": "application/x-www-form-urlencoded" }));
  if (!response.success) throw new ShopifyError("SHOPIFY_RESPONSE");
  if (!SHOPIFY_SCOPES.every((scope) => response.data.scope.split(",").map((item) => item.trim()).includes(scope))) {
    throw new ShopifyError("SCOPE_MISMATCH");
  }
  return { method: "DELEGATED", accessToken: response.data.access_token, shopify: { shop, expiresAt: Date.now() + response.data.expires_in * 1000 } };
}

const graphEnvelope = z.object({
  data: z.unknown().optional(),
  errors: z.array(z.object({ extensions: z.object({ code: z.string().optional() }).optional() })).optional(),
  extensions: z.object({ cost: z.object({ requestedQueryCost: z.number().optional(),
    throttleStatus: z.object({ currentlyAvailable: z.number(), restoreRate: z.number() }).optional(),
  }).optional() }).optional(),
});

export async function shopifyGraph<T>(businessId: string, credential: ProviderCredential, query: string, variables: object, schema: z.ZodType<T>): Promise<T> {
  if (credential.method !== "DELEGATED" || !credential.shopify) throw new ConnectionError("INVALID_CREDENTIAL");
  const { shop } = requireShop(businessId, credential.shopify.shop);
  const result = graphEnvelope.safeParse(await request(shop, "/admin/api/" + SHOPIFY_VERSION + "/graphql.json",
    JSON.stringify({ query, variables }), { "Content-Type": "application/json", "X-Shopify-Access-Token": credential.accessToken }));
  if (!result.success) throw new ShopifyError("SHOPIFY_RESPONSE");
  const codes = result.data.errors?.map((item) => item.extensions?.code) ?? [];
  if (codes.includes("THROTTLED")) {
    const cost = result.data.extensions?.cost;
    const status = cost?.throttleStatus;
    const seconds = status && status.restoreRate > 0 ? ((cost?.requestedQueryCost ?? 0) - status.currentlyAvailable) / status.restoreRate : 2;
    throw new ShopifyError("RATE_LIMITED", Math.ceil(Math.max(1, seconds) * 1000));
  }
  if (codes.includes("ACCESS_DENIED")) throw new ShopifyError("SCOPE_MISMATCH");
  if (codes.includes("INTERNAL_SERVER_ERROR")) throw new ShopifyError("TEMPORARY");
  if (codes.length) throw new ShopifyError("SHOPIFY_RESPONSE");
  const parsed = schema.safeParse(result.data.data);
  if (!parsed.success) throw new ShopifyError("SHOPIFY_RESPONSE");
  return parsed.data;
}

const installation = z.object({ shop: z.object({
  id: gid("Shop"), name: z.string().min(1).max(160), myshopifyDomain: shopDomain,
  plan: z.object({ partnerDevelopment: z.boolean() }),
}), currentAppInstallation: z.object({ accessScopes: z.array(z.object({ handle: z.string() })) }) });

export const shopifyAdapter: ProviderAdapter = {
  id: "shopify", label: "Shopify development store", allowsApiKey: false,
  enabled() { try { configured(); return true; } catch { return false; } },
  scopesFor(capability) { return capability.startsWith("shopify:") && ["connect", "catalog", "orders", "inventory", "fulfillment"].includes(capability.slice(8)) ? SHOPIFY_SCOPES : undefined; },
  async inspect(credential, context) {
    if (credential.method !== "DELEGATED" || !credential.shopify) throw new ConnectionError("INVALID_CREDENTIAL");
    const data = await shopifyGraph(context.businessId, credential,
      "query SeedShop { shop { id name myshopifyDomain plan { partnerDevelopment } } currentAppInstallation { accessScopes { handle } } }", {}, installation);
    if (data.shop.myshopifyDomain !== credential.shopify.shop) throw new ConnectionError("ACCOUNT_MISMATCH");
    if (!data.shop.plan.partnerDevelopment) throw new ConnectionError("SHOPIFY_DEV_STORE");
    const actual = new Set(data.currentAppInstallation.accessScopes.map(({ handle }) => handle));
    const allowed = new Set<string>([...SHOPIFY_SCOPES, "read_inventory", "read_merchant_managed_fulfillment_orders"]);
    if (!SHOPIFY_SCOPES.every((scope) => actual.has(scope)) || [...actual].some((scope) => !allowed.has(scope))) throw new ConnectionError("SCOPE_MISMATCH");
    return { id: data.shop.id, label: data.shop.myshopifyDomain, scopes: SHOPIFY_SCOPES.slice(), expiresAt: new Date(credential.shopify.expiresAt) };
  },
  async renew(credential, context) {
    if (credential.method !== "DELEGATED" || !credential.shopify) throw new ConnectionError("INVALID_CREDENTIAL");
    return exchangeShopifyCredential(context.businessId, credential.shopify.shop);
  },
};
