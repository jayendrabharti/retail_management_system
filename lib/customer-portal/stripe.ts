import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { PortalError, portalId, portalOrigin } from "@/lib/customer-portal/access";

const prefix = (start: string) => z.string().max(180).regex(new RegExp("^" + start + "[A-Za-z0-9_]+$"));
const scopedId = z.string().regex(portalId);
const binding = z.object({ seed_portal_attempt: scopedId, seed_portal_invoice: scopedId });
export const stripeSession = z.object({
  object: z.literal("checkout.session"), id: prefix("cs_"), livemode: z.boolean(), mode: z.literal("payment"),
  status: z.enum(["open", "complete", "expired"]), payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  amount_total: z.number().int().nonnegative().max(99999999), currency: z.string().regex(/^[a-z]{3}$/),
  client_reference_id: scopedId, metadata: binding, payment_intent: prefix("pi_").nullable(), url: z.string().url().nullable().optional(),
});
export const stripeRefund = z.object({
  object: z.literal("refund"), id: prefix("re_"), amount: z.number().int().positive().max(99999999),
  currency: z.string().regex(/^[a-z]{3}$/), payment_intent: prefix("pi_"), status: z.string().max(40),
});
const stripeIntent = z.object({ id: prefix("pi_"), livemode: z.boolean(), metadata: z.record(z.string(), z.string()) });
export const stripeEvent = z.object({
  id: prefix("evt_"), type: z.string().max(120), livemode: z.boolean(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});
export type StripeSession = z.infer<typeof stripeSession>;
export type StripeRefund = z.infer<typeof stripeRefund>;

export function stripeConfig() {
  const live = process.env.SEED_PORTAL_STRIPE_MODE === "live";
  if (live && process.env.SEED_DEPLOYMENT_ENV !== "production") return null;
  if (process.env.SEED_PORTAL_STRIPE_MODE && !["test", "live"].includes(process.env.SEED_PORTAL_STRIPE_MODE)) return null;
  const businessId = process.env.SEED_PORTAL_STRIPE_BUSINESS_ID;
  const key = process.env.SEED_PORTAL_STRIPE_SECRET_KEY;
  const webhookSecret = process.env.SEED_PORTAL_STRIPE_WEBHOOK_SECRET;
  if (!businessId || !portalId.test(businessId) || !key ||
      !(live ? /^(sk|rk)_live_/ : /^(sk|rk)_test_/).test(key) ||
      !webhookSecret?.startsWith("whsec_") || (live && !portalOrigin().startsWith("https:"))) return null;
  return { businessId, live, key, webhookSecret, acceptNew: process.env.SEED_PORTAL_STRIPE_ACCEPT_NEW !== "0" };
}

type Config = NonNullable<ReturnType<typeof stripeConfig>>;
type CheckoutRequest = { id: string; documentId: string; businessId: string;
  amountMinor: number; currency: string; expiresAt: Date; number: string };

export class StripeUnavailable extends PortalError {}

export function hostedCheckoutUrl(session: StripeSession) {
  if (!session.url) return null;
  const url = new URL(session.url);
  return url.protocol === "https:" && url.hostname === "checkout.stripe.com" &&
    !url.username && !url.password && !url.port ? url.toString() : null;
}

export function createStripe(config: Config, request = fetch) {
  async function call<T>(path: string, schema: z.ZodType<T>, body?: URLSearchParams, idempotencyKey?: string): Promise<T> {
    try {
      const response = await request("https://api.stripe.com/v1/" + path, {
        method: body ? "POST" : "GET", body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(9000),
        headers: { Authorization: "Bearer " + config.key, "Stripe-Version": "2026-11-18.endive",
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
      });
      if (!response.ok) throw new Error();
      return schema.parse(await response.json());
    } catch {
      throw new StripeUnavailable("Stripe is unavailable or could not confirm this request. Check payment status before retrying.");
    }
  }

  return {
    create(input: CheckoutRequest) {
      const back = portalOrigin() + "/portal?" + new URLSearchParams({ shop: input.businessId, tab: "invoices" });
      const params = new URLSearchParams({
        mode: "payment", client_reference_id: input.id,
        "adaptive_pricing[enabled]": "false",
        success_url: back + "&checkout=returned", cancel_url: back + "&checkout=back",
        expires_at: String(Math.floor(input.expiresAt.getTime() / 1000)),
        "payment_method_types[0]": "card",
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][unit_amount]": String(input.amountMinor),
        "line_items[0][price_data][currency]": input.currency.toLowerCase(),
        "line_items[0][price_data][product_data][name]": "Invoice " + input.number,
        "metadata[seed_portal_attempt]": input.id,
        "metadata[seed_portal_invoice]": input.documentId,
        "payment_intent_data[metadata][seed_portal_attempt]": input.id,
        "payment_intent_data[metadata][seed_portal_invoice]": input.documentId,
      });
      return call("checkout/sessions", stripeSession, params, "seed-portal-checkout-" + input.id);
    },
    retrieve(sessionId: string) {
      return call("checkout/sessions/" + prefix("cs_").parse(sessionId), stripeSession);
    },
    expire(sessionId: string) {
      return call("checkout/sessions/" + prefix("cs_").parse(sessionId) + "/expire", stripeSession, new URLSearchParams(),
        "seed-portal-cancel-" + sessionId);
    },
    async locateIntent(intentId: string) {
      const intent = await call("payment_intents/" + prefix("pi_").parse(intentId), stripeIntent);
      const parsed = binding.safeParse(intent.metadata);
      return intent.id === intentId && intent.livemode === config.live && parsed.success ? parsed.data : null;
    },
    async refunds(intentId: string) {
      const result: StripeRefund[] = [];
      const search = new URLSearchParams({ payment_intent: prefix("pi_").parse(intentId), limit: "100" });
      const collection = z.object({ data: z.array(stripeRefund).max(100), has_more: z.boolean() });
      for (let page = 0; page < 3; page++) {
        const data = await call("refunds?" + search, collection);
        result.push(...data.data);
        if (!data.has_more) return result;
        const last = data.data.at(-1);
        if (!last) break;
        search.set("starting_after", last.id);
      }
      throw new StripeUnavailable("Refund history exceeds the reconciliation limit. Contact your payment administrator.");
    },
  };
}

export type StripeGateway = ReturnType<typeof createStripe>;

export function verifyStripeSignature(raw: string | Uint8Array, header: string | null, secret: string, now = Date.now()) {
  if (!header || header.length > 4096) return false;
  const parts = header.split(",").map((part) => part.trim().split("="));
  const times = parts.filter(([key]) => key === "t");
  if (times.length !== 1) return false;
  const timestamp = times[0][1];
  if (!/^[0-9]{1,12}$/.test(timestamp ?? "") || Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300) return false;
  const digest = createHmac("sha256", secret).update(timestamp + ".");
  if (typeof raw === "string") digest.update(raw, "utf8");
  else digest.update(raw);
  const computed = digest.digest();
  return parts.some(([key, value]) => key === "v1" && /^[0-9a-f]{64}$/i.test(value ?? "") &&
    timingSafeEqual(computed, Buffer.from(value, "hex")));
}

