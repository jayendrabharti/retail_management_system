import "server-only";
import type { PrismaClient } from "@prisma/client";
import { PaymentBindingError, applyStripeRefund, applyStripeSession } from "@/lib/customer-portal/payments";
import { StripeUnavailable, stripeEvent, stripeRefund, stripeSession, verifyStripeSignature, type StripeGateway } from "@/lib/customer-portal/stripe";

const sessionEvents = new Set(["checkout.session.completed", "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed", "checkout.session.expired"]);
const refundEvents = new Set(["refund.created", "refund.updated", "refund.failed"]);
const maxBytes = 256 * 1024;
const respond = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

async function readBody(request: Request) {
  if (!request.body || Number(request.headers.get("content-length")) > maxBytes) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let count = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(chunks, count);
    count += value.byteLength;
    if (count > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

export async function receiveStripeWebhook(db: PrismaClient, gateway: StripeGateway, config: {
  businessId: string; live: boolean; webhookSecret: string;
}, request: Request) {
  const raw = await readBody(request).catch(() => null);
  if (raw === null) return respond(413);
  if (!verifyStripeSignature(raw, request.headers.get("stripe-signature"), config.webhookSecret)) return respond(400);
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); } catch { return respond(400); }
  const parsed = stripeEvent.safeParse(payload);
  if (!parsed.success || parsed.data.livemode !== config.live) return respond(400);
  const event = parsed.data;
  const resource = event.data.object;
  const identity = { id: event.id, kind: event.type };

  try {
    if (sessionEvents.has(event.type)) {
      const metadata = resource.metadata;
      if (!metadata || typeof metadata !== "object" || !("seed_portal_attempt" in metadata)) return respond(204);
      const session = stripeSession.safeParse(resource);
      if (!session.success || (event.type === "checkout.session.async_payment_succeeded" && session.data.payment_status !== "paid") ||
          (event.type === "checkout.session.completed" && session.data.status !== "complete") ||
          (event.type === "checkout.session.expired" && session.data.status !== "expired")) return respond(400);
      await applyStripeSession(db, config, session.data, identity);
    } else if (refundEvents.has(event.type) && resource.payment_intent) {
      const refund = stripeRefund.safeParse(resource);
      if (!refund.success) return respond(400);
      const attempt = await db.portalPayment.findFirst({ where: { businessId: config.businessId, live: config.live,
        intentId: refund.data.payment_intent } });
      if (!attempt || (!attempt.appliedAt && attempt.status !== "REVIEW" && attempt.status !== "REFUNDED")) {
        const linkage = attempt ? { seed_portal_attempt: attempt.id, seed_portal_invoice: attempt.documentId }
          : await gateway.locateIntent(refund.data.payment_intent);
        if (!linkage) return respond(204);
        const linked = await db.portalPayment.findFirst({ where: { id: linkage.seed_portal_attempt, documentId: linkage.seed_portal_invoice,
          businessId: config.businessId, live: config.live } });
        if (!linked?.sessionId) throw new StripeUnavailable("The Checkout Session has not been recorded yet.");
        const checkout = await gateway.retrieve(linked.sessionId);
        if (checkout.payment_intent !== refund.data.payment_intent || checkout.payment_status !== "paid") {
          throw new StripeUnavailable("Checkout has not confirmed the original payment yet.");
        }
        await applyStripeSession(db, config, checkout);
      }
      await applyStripeRefund(db, config, refund.data, identity);
    }
  } catch (error) {
    if (error instanceof PaymentBindingError) return respond(400);
    if (!(error instanceof StripeUnavailable)) console.error("Customer portal webhook could not be recorded", error instanceof Error ? error.name : "Unknown error");
    return respond(503);
  }
  return respond(204);
}

