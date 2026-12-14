"use server";

import { z } from "zod";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import prisma from "@/prisma/client";
import { createSupabaseClient } from "@/supabase/server";
import { currentWarehouseActor } from "@/lib/current-warehouse-access";
import { lockBusinessStock } from "@/lib/warehouse-access";
import { activeCustomer, enroll, makeInvite, PortalError, portalEmail, portalId, portalOrigin, readInvite,
  requirePortalAccount, revokeMember, revokePartyPortalAccess } from "@/lib/customer-portal/access";
import { requirePortalIdentity } from "@/lib/customer-portal/identity";
import { setInvoicePublication } from "@/lib/customer-portal/documents";
import { beginPortalCheckout, paymentLabels, reconcileCheckout } from "@/lib/customer-portal/payments";
import { createStripe, stripeConfig } from "@/lib/customer-portal/stripe";

export type PortalFormResult = { error?: string; message?: string; url?: string; refresh?: true; invitationId?: string };
const id = z.string().regex(portalId, "Select a valid record.");
const email = z.string().trim().email("Enter a valid email address.").max(254);
const feedback = (error: unknown): PortalFormResult => {
  if (error instanceof PortalError) return { error: error.message };
  if (error instanceof z.ZodError) return { error: error.issues[0]?.message || "Check the form fields." };
  console.error("Customer portal action failed", error instanceof Error ? error.name : "Unknown error");
  return { error: "The request could not be completed. Please retry." };
};

export async function requestPortalLinkAction(_: PortalFormResult, form: FormData): Promise<PortalFormResult> {
  try {
    const token = form.get("invitation");
    const invitation = typeof token === "string" && token ? await readInvite(prisma, token) : null;
    if (invitation?.acceptedAt) throw new PortalError("This invitation has already been accepted. Use customer sign-in.");
    const address = invitation?.email ?? portalEmail(email.parse(form.get("email")));
    const origin = portalOrigin();
    const { auth } = await createSupabaseClient();
    const { error } = await auth.signInWithOtp({ email: address, options: {
      shouldCreateUser: !!invitation, emailRedirectTo: origin + "/portal/auth",
    } });
    if (error && invitation) throw new PortalError("Could not send the verification link. Wait a minute and try again.");
    (await cookies()).set("seed_portal_enrollment", !error && invitation ? String(token) : "", {
      path: "/portal", httpOnly: true, secure: origin.startsWith("https:"), sameSite: "lax",
      maxAge: !error && invitation ? 900 : 0,
    });
    return { message: "Check your email. Open the sign-in link in this same browser." };
  } catch (error) { return feedback(error); }
}

export async function acceptPortalInviteAction(_: PortalFormResult, form: FormData): Promise<PortalFormResult> {
  let businessId;
  try {
    const identity = await requirePortalIdentity();
    const token = z.string().length(43, "Open the invitation link from your seller.").parse(form.get("invitation"));
    businessId = (await enroll(prisma, token, identity)).businessId;
  } catch (error) { return feedback(error); }
  redirect("/portal?shop=" + encodeURIComponent(businessId));
}

export async function signOutPortalAction() {
  const { auth } = await createSupabaseClient();
  await auth.signOut({ scope: "local" });
  redirect("/portal/sign-in");
}

export async function updatePortalProfileAction(_: PortalFormResult, form: FormData): Promise<PortalFormResult> {
  try {
    const identity = await requirePortalIdentity();
    const shop = id.parse(form.get("shop"));
    const displayName = z.string().trim().max(80, "Display name must be 80 characters or fewer.").parse(form.get("displayName"));
    await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, shop);
      const account = await requirePortalAccount(tx, identity, shop);
      await tx.customerPortalMember.update({ where: { id: account.id }, data: { displayName } });
    });
    return { message: "Profile saved.", refresh: true };
  } catch (error) { return feedback(error); }
}

export async function payPortalInvoiceAction(_: PortalFormResult, form: FormData): Promise<PortalFormResult> {
  let checkoutUrl;
  try {
    const identity = await requirePortalIdentity();
    const shop = id.parse(form.get("shop"));
    const document = id.parse(form.get("document"));
    const config = stripeConfig();
    if (!config?.acceptNew || shop !== config.businessId) throw new PortalError("New online payments are unavailable for this seller.");
    checkoutUrl = await beginPortalCheckout(prisma, config, createStripe(config), identity, document);
  } catch (error) { return feedback(error); }
  redirect(checkoutUrl);
}

export async function cancelPortalPaymentAction(_: PortalFormResult, form: FormData): Promise<PortalFormResult> {
  try {
    const identity = await requirePortalIdentity();
    const shop = id.parse(form.get("shop"));
    const payment = id.parse(form.get("payment"));
    const config = stripeConfig();
    if (!config || shop !== config.businessId) throw new PortalError("Online payments are unavailable for this seller.");
    const attempt = await prisma.$transaction(async (tx) => {
      const account = await requirePortalAccount(tx, identity, shop);
      return tx.portalPayment.findFirst({ where: { id: payment, businessId: account.businessId, partyId: account.partyId,
        status: "OPEN" } });
    });
    if (!attempt) throw new PortalError("This checkout cannot be cancelled.");
    const result = await reconcileCheckout(prisma, config, createStripe(config), attempt, true);
    return { message: paymentLabels[result.status] + ".", refresh: true };
  } catch (error) { return feedback(error); }
}

export async function manageCustomerPortalAction(_: PortalFormResult, form: FormData): Promise<PortalFormResult> {
  try {
    const operation = z.enum(["save-email", "invite", "revoke-invite", "revoke-member", "publish", "withdraw"]).parse(form.get("operation"));
    const record = id.parse(form.get("record"));
    const actor = await currentWarehouseActor().catch(() => null);
    if (!actor?.isAdmin) throw new PortalError("Business administration is required.");
    const origin = operation === "invite" ? portalOrigin() : "";
    const result = await prisma.$transaction(async (tx) => {
      await lockBusinessStock(tx, actor.businessId);
      const current = await currentWarehouseActor(tx).catch(() => null);
      if (!current?.isAdmin || current.businessId !== actor.businessId) throw new PortalError("Business administration is required.");
      if (operation === "save-email") {
        const address = portalEmail(email.parse(form.get("email")));
        const scope = { id: record, businessId: current.businessId, ...activeCustomer };
        const customer = await tx.party.findFirst({ where: scope, select: { email: true } });
        if (!customer) throw new PortalError("Active customer not found.");
        if (portalEmail(customer.email ?? "") !== address) {
          await tx.party.update({ where: scope, data: { email: address } });
          await revokePartyPortalAccess(tx, current.businessId, record);
        }
        return { message: "Customer email saved." };
      }
      if (operation === "invite") {
        const hours = z.coerce.number().int().min(1).max(168).parse(form.get("hours"));
        const invitation = await makeInvite(tx, { businessId: current.businessId, partyId: record, createdBy: current.actorId, hours });
        return { invitationId: invitation.id, url: origin + "/portal/join#" + invitation.token,
          message: "Invitation created. Share this link privately with the customer." };
      }
      if (operation === "revoke-invite") {
        const revoked = await tx.customerPortalInvite.updateMany({ where: { id: record, businessId: current.businessId,
          acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
        if (!revoked.count) throw new PortalError("This pending invitation was not found.");
        return { message: "Invitation revoked." };
      }
      if (operation === "revoke-member") {
        await revokeMember(tx, current.businessId, record);
        return { message: "Customer access revoked." };
      }
      await setInvoicePublication(tx, current.businessId, record, operation === "publish", current.actorId);
      return { message: operation === "publish" ? "Invoice published." : "Invoice withdrawn." };
    });
    return result.invitationId ? result : { ...result, refresh: true };
  } catch (error) { return feedback(error); }
}

export async function reconcilePortalPaymentAction(_: PortalFormResult, form: FormData): Promise<PortalFormResult> {
  try {
    const payment = id.parse(form.get("payment"));
    const actor = await currentWarehouseActor().catch(() => null);
    if (!actor?.isAdmin) throw new PortalError("Business administration is required.");
    const config = stripeConfig();
    if (!config || config.businessId !== actor.businessId) throw new PortalError("Stripe is unavailable for this seller.");
    const attempt = await prisma.portalPayment.findFirst({ where: { id: payment, businessId: actor.businessId } });
    if (!attempt) throw new PortalError("Payment was not found.");
    const recovered = form.get("session");
    const recoveredSessionId = recovered ? z.string().max(180).regex(/^cs_[A-Za-z0-9_]+$/, "Enter a Stripe Checkout Session ID.").parse(recovered) : undefined;
    const reconciled = await reconcileCheckout(prisma, config, createStripe(config), attempt, form.get("cancel") === "1", recoveredSessionId);
    return { message: paymentLabels[reconciled.status] + ".", refresh: true };
  } catch (error) { return feedback(error); }
}

