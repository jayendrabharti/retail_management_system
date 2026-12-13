import Link from "next/link";
import prisma from "@/prisma/client";
import { manageCustomerPortalAction, reconcilePortalPaymentAction } from "@/actions/customer-portal";
import { currentWarehouseActor } from "@/lib/current-warehouse-access";
import { activeCustomer, portalId } from "@/lib/customer-portal/access";
import { paymentLabels } from "@/lib/customer-portal/payments";
import { stripeConfig } from "@/lib/customer-portal/stripe";
import { documentNumber } from "@/lib/document-layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PortalForm, PortalNotice } from "@/app/portal/portal-form";

export const dynamic = "force-dynamic";
const dateTime = (value: Date) => value.toISOString().replace("T", " ").slice(0, 16) + " UTC";
const hidden = (operation: string, record: string) => <>
  <input type="hidden" name="operation" value={operation} />
  <input type="hidden" name="record" value={record} />
</>;

export default async function StaffCustomerPortal({ searchParams }: { searchParams: Promise<{ q?: string; party?: string }> }) {
  const actor = await currentWarehouseActor().catch(() => null);
  if (!actor?.isAdmin) return <div className="p-6"><h1 className="text-xl font-semibold">Customer portal</h1>
    <p className="mt-2 text-sm">Business administration is required to manage customer access and payments.</p></div>;
  const { q, party } = await searchParams;
  const query = typeof q === "string" ? q.trim().slice(0, 100) : "";
  const businessId = actor.businessId;
  const match = { businessId, ...activeCustomer };
  const [customers, selected] = await Promise.all([
    prisma.party.findMany({ where: { ...match, ...(query ? { OR: [
      { name: { contains: query, mode: "insensitive" } }, { email: { contains: query, mode: "insensitive" } },
    ] } : {}) }, orderBy: [{ name: "asc" }, { id: "asc" }], take: 30, select: { id: true, name: true, email: true } }),
    typeof party === "string" && portalId.test(party) ? prisma.party.findFirst({ where: { ...match, id: party },
      select: { id: true, name: true, email: true } }) : null,
  ]);
  const stripe = stripeConfig();
  const merchant = stripe?.businessId === businessId ? stripe : null;
  const scope = { businessId, ...(selected ? { partyId: selected.id } : {}) };
  const attempts = await prisma.portalPayment.findMany({ where: scope, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30,
    select: { id: true, status: true, currency: true, amountMinor: true, live: true, createdAt: true, sessionId: true,
      intentId: true, reviewReason: true, document: { select: { number: true } }, party: { select: { name: true } },
      events: { orderBy: { receivedAt: "desc" }, take: 10, select: { kind: true, outcome: true, receivedAt: true } },
      refunds: { select: { providerId: true, amountMinor: true } },
    },
  });
  const [invites, members, documents, recentSales] = selected ? await Promise.all([
    prisma.customerPortalInvite.findMany({ where: scope, take: 30, orderBy: { createdAt: "desc" },
      select: { id: true, email: true, expiresAt: true, acceptedAt: true, revokedAt: true } }),
    prisma.customerPortalMember.findMany({ where: scope, orderBy: { createdAt: "desc" }, take: 30,
      select: { id: true, email: true, displayName: true, revokedAt: true } }),
    prisma.issuedDocument.findMany({ where: { businessId, portalPartyId: selected.id, kind: "INVOICE", sourceType: "SALE" },
      orderBy: { number: "desc" }, take: 30, select: { id: true, number: true, portalPublication: { select: { withdrawnAt: true } } } }),
    prisma.sale.findMany({ where: scope, orderBy: { saleNumber: "desc" }, take: 30,
      select: { id: true, saleNumber: true, warehouseId: true } }),
  ]) : [[], [], [], []];
  return <div className="mx-auto grid max-w-5xl gap-5 p-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">Customer portal</h1>
        <p className="mt-1 text-sm text-muted-foreground">Manage verified customer access, published invoices and Stripe payments.</p></div>
      <Button asChild size="sm" variant="outline"><Link href="/portal/sign-in">Open customer sign-in</Link></Button>
    </div>
    <PortalNotice />
    <Card><CardHeader><CardTitle>Find a customer</CardTitle></CardHeader><CardContent className="grid gap-3">
      <form className="flex flex-wrap gap-2"><Input name="q" type="search" aria-label="Customer name or email"
        placeholder="Customer name or email" defaultValue={query} maxLength={100} className="w-72" />
        <Button type="submit" size="sm" variant="outline">Search customers</Button></form>
      {!customers.length && <p className="text-sm">No active customers found.</p>}
      <ul className="grid gap-2 text-sm">{customers.map((row) => <li key={row.id}>
        <a className="underline" aria-current={selected?.id === row.id ? "true" : undefined}
          href={"/settings/customer-portal?" + new URLSearchParams({ q: query, party: row.id })}>{row.name}</a>
        {row.email && <span className="ml-2 text-muted-foreground">{row.email}</span>}
      </li>)}</ul>
    </CardContent></Card>
    {selected && <div key={selected.id} className="grid gap-5">
      <Card><CardHeader><CardTitle>Customer access · {selected.name}</CardTitle></CardHeader><CardContent className="grid gap-4">
        <PortalForm action={manageCustomerPortalAction} label="Save customer email" outline>
          {hidden("save-email", selected.id)}
          <label className="grid gap-1 text-sm">Customer email
            <Input key={selected.email} type="email" name="email" defaultValue={selected.email ?? ""} maxLength={254} required />
          </label>
          <p className="text-sm text-muted-foreground">Changing this email revokes existing invitations and portal access for this customer. Send a new invitation afterward.</p>
        </PortalForm>
        <PortalForm action={manageCustomerPortalAction} label="Create invitation" disabled={!selected.email}>
          {hidden("invite", selected.id)}
          <label className="grid gap-1 text-sm">Expires after (hours)
            <Input type="number" min={1} max={168} defaultValue={72} name="hours" required />
          </label>
        </PortalForm>
        <section className="grid gap-2"><h3 className="font-medium">Invitations</h3>
          {!invites.length && <p className="text-sm">No invitations created.</p>}
          {invites.map((row) => {
            const status = row.revokedAt ? "Revoked" : row.acceptedAt ? "Accepted" : row.expiresAt <= new Date() ? "Expired" : "Pending";
            return <div key={row.id} className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-3 text-sm">
              <p>{row.email} · {status} · Expires {dateTime(row.expiresAt)}</p>
              {status === "Pending" && <PortalForm action={manageCustomerPortalAction} label="Revoke invitation" outline>
                {hidden("revoke-invite", row.id)}
              </PortalForm>}
            </div>;
          })}
        </section>
        <section className="grid gap-2"><h3 className="font-medium">Verified customer access</h3>
          {!members.length && <p className="text-sm">No verified customers enrolled.</p>}
          {members.map((row) => <div key={row.id} className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-3 text-sm">
            <p>{row.displayName || row.email} · {row.revokedAt ? "Revoked" : "Active"}</p>
            {!row.revokedAt && <PortalForm action={manageCustomerPortalAction} label="Revoke access" outline>{hidden("revoke-member", row.id)}</PortalForm>}
          </div>)}
        </section>
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Invoice publication</CardTitle></CardHeader><CardContent className="grid gap-3">
        <p className="text-sm">Publish an issued invoice to let this customer view the private copy. For an older issue, create a replacement first.</p>
        {!documents.length && <p className="text-sm">No issued invoices with a verified customer link.</p>}
        {documents.map((doc) => {
          const published = doc.portalPublication?.withdrawnAt === null;
          return <div key={doc.id} className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-3 text-sm">
            <p>{documentNumber("INVOICE", doc.number)} · {published ? "Published" : "Private to staff"}</p>
            <PortalForm action={manageCustomerPortalAction} label={published ? "Withdraw from portal" : "Publish invoice"} outline={published}>
              {hidden(published ? "withdraw" : "publish", doc.id)}
            </PortalForm>
          </div>;
        })}
        {recentSales.length > 0 && <details className="grid gap-2"><summary className="cursor-pointer text-sm font-medium">Issue an invoice for a recent sale</summary>
          <ul className="mt-2 grid gap-2 text-sm">{recentSales.map((sale) => <li key={sale.id}>
            <Link className="underline" href={"/bills/documents?" + new URLSearchParams({ kind: "INVOICE",
              warehouse: sale.warehouseId ?? "default:" + businessId, sourceType: "SALE", source: sale.id })}>
              Sale #{sale.saleNumber} · Issue & print
            </Link>
          </li>)}</ul>
        </details>}
      </CardContent></Card>
    </div>}
    <Card><CardHeader><CardTitle>Stripe payment reconciliation</CardTitle></CardHeader><CardContent className="grid gap-4">
      <p className="text-sm">{merchant ? merchant.live ? "Live Stripe account configured." : "Stripe sandbox configured." :
        "Online payments are disabled for this business. Customer order and invoice access remains available."}</p>
      {merchant && !merchant.acceptNew && <p className="text-sm">New checkouts are paused. Existing payments can still be reconciled.</p>}
      {!attempts.length && <p className="text-sm">No payment attempts found.</p>}
      {attempts.map((payment) => <article key={payment.id} className="grid gap-2 rounded-md border p-3 text-sm">
        <p className="font-medium">{paymentLabels[payment.status]} · {documentNumber("INVOICE", payment.document.number)} · {payment.party.name}</p>
        <p>{payment.currency} {(payment.amountMinor / 100).toFixed(2)} · {dateTime(payment.createdAt)}</p>
        {payment.reviewReason && <p role="status">{payment.reviewReason}</p>}
        <details><summary className="cursor-pointer">Provider references and events</summary>
          <dl className="mt-2 grid gap-1 break-all"><div>Attempt · {payment.id}</div>
            <div>Session · {payment.sessionId || "Unconfirmed"}</div><div>Payment intent · {payment.intentId || "Unconfirmed"}</div></dl>
          {payment.events.length > 0 && <ul className="mt-2 grid gap-1">{payment.events.map((event, index) =>
            <li key={index}>{dateTime(event.receivedAt)} · {event.kind} · {event.outcome}</li>)}</ul>}
          {payment.refunds.map((row) => <p key={row.providerId}>Refund {row.providerId} · {payment.currency} {(row.amountMinor / 100).toFixed(2)}</p>)}
        </details>
        {merchant && merchant.live === payment.live && <>
          <PortalForm action={reconcilePortalPaymentAction} label="Reconcile with Stripe" outline>
            <input type="hidden" name="payment" value={payment.id} />
            {!payment.sessionId && <label className="grid gap-1">Stripe Checkout Session ID
              <Input name="session" maxLength={180} placeholder="cs_test_…" required />
            </label>}
          </PortalForm>
          {payment.status === "OPEN" && <PortalForm action={reconcilePortalPaymentAction} label="Expire open checkout" outline>
            <input type="hidden" name="payment" value={payment.id} /><input type="hidden" name="cancel" value="1" />
          </PortalForm>}
        </>}
      </article>)}
    </CardContent></Card>
  </div>;
}

