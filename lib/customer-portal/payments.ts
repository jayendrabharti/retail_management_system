import "server-only";
import type { PortalPayment, Prisma, PrismaClient } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/client";
import { postCommercialLedger } from "@/lib/commercial-money";
import { documentNumber } from "@/lib/document-layout";
import { lockBusinessStock } from "@/lib/warehouse-access";
import { PortalError, requirePortalAccount, type VerifiedIdentity } from "@/lib/customer-portal/access";
import { documentTotal, invoiceSaleFields, portalInvoice } from "@/lib/customer-portal/documents";
import { hostedCheckoutUrl, StripeUnavailable, type StripeGateway, type StripeRefund, type StripeSession } from "@/lib/customer-portal/stripe";

type DB = Pick<PrismaClient, "portalPayment" | "$transaction">;
type Merchant = { businessId: string; live: boolean };
const checkoutHours = 2;
const inProgress = ["STARTING", "OPEN", "PENDING", "REVIEW"] as const;
const minimumMinor: Record<string, number> = { USD: 50, INR: 50, EUR: 50, GBP: 30, CAD: 50, AUD: 50 };

export const paymentLabels = {
  STARTING: "Checkout being prepared", OPEN: "Checkout open", PENDING: "Payment pending",
  PAID: "Payment confirmed", CANCELLED: "Checkout cancelled or expired", FAILED: "Payment failed",
  REVIEW: "Payment under review", REFUNDED: "Payment refunded",
};

export class PaymentBindingError extends PortalError {}

export function payableBalance(invoice: NonNullable<Awaited<ReturnType<typeof portalInvoice>>>) {
  const { sale, snapshot } = invoice;
  const currency = snapshot.document.currency.toUpperCase();
  const amount = sale.balanceAmount.mul(100);
  const minimum = minimumMinor[currency];
  if (!sale.warehouseId || sale.channelOrder || sale.status === "CANCELLED" ||
      sale.business.currency.toUpperCase() !== currency || !documentTotal(snapshot)?.eq(sale.totalAmount) ||
      minimum === undefined || !amount.isInteger() || amount.lt(minimum) || amount.gt(99999999)) return null;
  return { amountMinor: amount.toNumber(), currency };
}

function checkSession(attempt: PortalPayment, session: StripeSession) {
  if (attempt.live !== session.livemode || attempt.id !== session.client_reference_id ||
      attempt.id !== session.metadata.seed_portal_attempt || attempt.documentId !== session.metadata.seed_portal_invoice ||
      attempt.amountMinor !== session.amount_total || attempt.currency !== session.currency.toUpperCase() ||
      (attempt.sessionId && attempt.sessionId !== session.id) ||
      (attempt.intentId && attempt.intentId !== session.payment_intent) ||
      (session.payment_status === "paid" && (session.status !== "complete" || !session.payment_intent))) {
    throw new PaymentBindingError("The Stripe Checkout identifiers, amount, currency, or mode do not match this payment.");
  }
}

async function paymentEvent(tx: Prisma.TransactionClient, attemptId: string, event: EventIdentity | undefined, outcome: string) {
  if (event) await tx.portalPaymentEvent.create({ data: { paymentId: attemptId, providerId: event.id, kind: event.kind, outcome } });
}

type EventIdentity = { id: string; kind: string };

export async function applyStripeSession(db: DB, merchant: Merchant, session: StripeSession, event?: EventIdentity) {
  return db.$transaction(async (tx) => {
    await lockBusinessStock(tx, merchant.businessId);
    const attempt = await tx.portalPayment.findFirst({ where: { id: session.metadata.seed_portal_attempt,
      businessId: merchant.businessId, live: merchant.live } });
    if (!attempt) throw new PaymentBindingError("This Stripe Checkout is outside the configured merchant.");
    const recorded = event ? await tx.portalPaymentEvent.findUnique({ where: { providerId: event.id } }) : null;
    if (recorded && recorded.paymentId !== attempt.id) throw new PaymentBindingError("This event belongs to another payment.");
    // Events delivered out of order can lack an intent that was assigned after the older event.
    checkSession(attempt, { ...session, payment_intent: session.payment_status === "paid" ? session.payment_intent : session.payment_intent ?? attempt.intentId });
    if (recorded) return attempt;

    const binding = { sessionId: session.id, intentId: session.payment_intent ?? attempt.intentId };
    let next: Prisma.PortalPaymentUpdateInput = binding;
    if (session.payment_status === "paid" && !attempt.appliedAt && attempt.status !== "REFUNDED") {
      const sale = await tx.sale.findFirst({ where: { id: attempt.saleId, businessId: attempt.businessId, partyId: attempt.partyId },
        select: invoiceSaleFields });
      const amount = new Decimal(attempt.amountMinor).div(100);
      const previousRefunds = await tx.portalPaymentRefund.findMany({ where: { paymentId: attempt.id } });
      const net = amount.minus(previousRefunds.reduce((sum, refund) => sum.plus(new Decimal(refund.amountMinor).div(100)), new Decimal(0)));
      if (!sale || !sale.warehouseId || sale.channelOrder || sale.status === "CANCELLED" ||
          sale.business.currency.toUpperCase() !== attempt.currency || sale.balanceAmount.lt(net)) {
        next = { ...binding, status: "REVIEW", reviewReason: "Stripe captured payment but the active invoice, customer, currency or remaining balance changed. Reconcile or refund in Stripe." };
      } else {
        await tx.sale.update({ where: { id: sale.id }, data: { paidAmount: { increment: net }, balanceAmount: { decrement: net } } });
        const entry = { businessId: attempt.businessId, saleId: sale.id, partyId: attempt.partyId };
        await postCommercialLedger(tx, entry,
          amount, "stripeClearing", "receivable", "RECEIPT", "stripe:" + session.id, "Stripe invoice receipt");
        for (const refund of previousRefunds) {
          await postCommercialLedger(tx, entry, new Decimal(refund.amountMinor).div(-100),
            "stripeClearing", "receivable", "ADJUSTMENT", "stripe-refund:" + refund.providerId, "Stripe invoice refund");
        }
        next = { ...binding, status: "PAID", appliedAt: new Date(), reviewReason: null };
      }
    } else if (["STARTING", "OPEN", "PENDING"].includes(attempt.status)) {
      if (session.status === "expired") next = { ...binding, status: "CANCELLED" };
      else if (event?.kind === "checkout.session.async_payment_failed") next = { ...binding, status: "FAILED" };
      else if (session.status === "complete") next = { ...binding, status: "PENDING" };
      else if (attempt.status !== "PENDING") next = { ...binding, status: "OPEN" };
    }
    const updated = await tx.portalPayment.update({ where: { id: attempt.id }, data: next });
    await paymentEvent(tx, attempt.id, event, updated.status);
    return updated;
  });
}

export async function applyStripeRefund(db: DB, merchant: Merchant, refund: StripeRefund, event?: EventIdentity) {
  return db.$transaction(async (tx) => {
    await lockBusinessStock(tx, merchant.businessId);
    const attempt = await tx.portalPayment.findFirst({ where: { businessId: merchant.businessId, live: merchant.live,
      intentId: refund.payment_intent } });
    if (!attempt) throw new PaymentBindingError("The refund does not match a recorded Stripe payment.");
    if (attempt.currency !== refund.currency.toUpperCase() || refund.amount > attempt.amountMinor) {
      throw new PaymentBindingError("The Stripe refund amount or currency does not match the payment.");
    }
    if (event) {
      const received = await tx.portalPaymentEvent.findUnique({ where: { providerId: event.id } });
      if (received && received.paymentId !== attempt.id) throw new PaymentBindingError("This event belongs to another payment.");
      if (received) return attempt;
    }
    const processed = await tx.portalPaymentRefund.findUnique({ where: { providerId: refund.id } });
    if (processed && (processed.paymentId !== attempt.id || processed.amountMinor !== refund.amount)) {
      throw new PaymentBindingError("The Stripe refund reference is already bound to different details.");
    }
    if (processed || refund.status !== "succeeded") {
      await paymentEvent(tx, attempt.id, event, processed ? "REFUND_REPLAY" : "REFUND_" + refund.status.toUpperCase());
      return attempt;
    }
    if (!attempt.appliedAt && attempt.status !== "REVIEW") throw new StripeUnavailable("Reconcile the checkout before applying its refund.");

    const prior = await tx.portalPaymentRefund.aggregate({ where: { paymentId: attempt.id }, _sum: { amountMinor: true } });
    const refunded = (prior._sum.amountMinor ?? 0) + refund.amount;
    if (refunded > attempt.amountMinor) throw new PaymentBindingError("Cumulative refunds exceed the Stripe payment.");
    if (attempt.appliedAt) {
      const sale = await tx.sale.findFirst({ where: { id: attempt.saleId, businessId: attempt.businessId, partyId: attempt.partyId },
        select: invoiceSaleFields });
      const amount = new Decimal(refund.amount).div(100);
      if (!sale || sale.business.currency.toUpperCase() !== attempt.currency || sale.paidAmount.lt(amount)) {
        const reviewed = await tx.portalPayment.update({ where: { id: attempt.id }, data: { status: "REVIEW",
          reviewReason: "Stripe refunded the customer but the invoice identity, currency or paid balance changed. Reconcile after correction." } });
        await paymentEvent(tx, attempt.id, event, "REFUND_REVIEW");
        return reviewed;
      }
      await tx.sale.update({ where: { id: sale.id }, data: { paidAmount: { decrement: amount }, balanceAmount: { increment: amount } } });
      await postCommercialLedger(tx, { businessId: attempt.businessId, saleId: sale.id, partyId: attempt.partyId },
        amount.neg(), "stripeClearing", "receivable", "ADJUSTMENT", "stripe-refund:" + refund.id, "Stripe invoice refund");
    }
    await tx.portalPaymentRefund.create({ data: { providerId: refund.id, paymentId: attempt.id, amountMinor: refund.amount } });
    const full = refunded === attempt.amountMinor;
    const updated = await tx.portalPayment.update({ where: { id: attempt.id }, data: {
      status: full ? "REFUNDED" : attempt.appliedAt ? "PAID" : "REVIEW",
      ...(full || attempt.appliedAt ? { reviewReason: null } : {}),
    } });
    await paymentEvent(tx, attempt.id, event, full ? "REFUNDED" : "PARTIAL_REFUND");
    return updated;
  });
}

export async function beginPortalCheckout(db: DB, merchant: Merchant, gateway: StripeGateway, identity: VerifiedIdentity, documentId: string) {
  const { attempt, number } = await db.$transaction(async (tx) => {
    await lockBusinessStock(tx, merchant.businessId);
    const account = await requirePortalAccount(tx, identity, merchant.businessId);
    const invoice = await portalInvoice(tx, account, documentId);
    const balance = invoice && payableBalance(invoice);
    if (!invoice || !balance) throw new PortalError("This invoice is unavailable for online payment or has no eligible outstanding balance.");
    const existing = await tx.portalPayment.findFirst({ where: { businessId: account.businessId, saleId: invoice.sale.id,
      status: { in: [...inProgress] } }, orderBy: { createdAt: "desc" } });
    if (existing && (existing.partyId !== account.partyId || existing.documentId !== documentId || existing.live !== merchant.live ||
        existing.amountMinor !== balance.amountMinor || existing.currency !== balance.currency ||
        !["STARTING", "OPEN"].includes(existing.status))) {
      throw new PortalError("Another payment is awaiting confirmation or review. Check its status with your seller.");
    }
    const attempt = existing ?? await tx.portalPayment.create({ data: {
      businessId: account.businessId, partyId: account.partyId, saleId: invoice.sale.id, documentId,
      ...balance, live: merchant.live, expiresAt: new Date(Date.now() + checkoutHours * 3600000),
    } });
    return { attempt, number: documentNumber("INVOICE", invoice.row.number) };
  });

  if (!attempt.sessionId && attempt.expiresAt.getTime() - Date.now() < 3600000) {
    throw new PortalError("This checkout needs reconciliation before it can be retried. Contact your seller.");
  }
  const session = attempt.sessionId ? await gateway.retrieve(attempt.sessionId) : await gateway.create({ ...attempt, number });
  const updated = await applyStripeSession(db, merchant, session);
  const authorized = await db.$transaction(async (tx) => {
    const account = await requirePortalAccount(tx, identity, merchant.businessId);
    const invoice = await portalInvoice(tx, account, documentId);
    return invoice && payableBalance(invoice)?.amountMinor === updated.amountMinor;
  });
  const url = hostedCheckoutUrl(session);
  if (!authorized || updated.status !== "OPEN" || !url) throw new PortalError("Checkout has changed. Refresh the invoice to see its current status.");
  return url;
}

export async function reconcileCheckout(db: DB, merchant: Merchant, gateway: StripeGateway, attempt: PortalPayment,
  cancel = false, recoveredSessionId?: string) {
  if (attempt.businessId !== merchant.businessId || attempt.live !== merchant.live) throw new PaymentBindingError("The payment belongs to a different Stripe setup.");
  const sessionId = attempt.sessionId ?? recoveredSessionId;
  if (!sessionId) throw new PortalError("Session creation is unconfirmed. Retry within one hour, or enter the Checkout Session ID from Stripe.");
  let session = await gateway.retrieve(sessionId);
  checkSession(attempt, session);
  if (cancel && session.status === "open") {
    try { session = await gateway.expire(sessionId); }
    catch { session = await gateway.retrieve(sessionId); }
  }
  let result = await applyStripeSession(db, merchant, session);
  if (result.intentId && session.payment_status === "paid") {
    for (const refund of await gateway.refunds(result.intentId)) result = await applyStripeRefund(db, merchant, refund);
  }
  return result;
}

