import Link from "next/link";
import { redirect } from "next/navigation";
import type { Prisma } from "@prisma/client";
import prisma from "@/prisma/client";
import { cancelPortalPaymentAction, payPortalInvoiceAction, signOutPortalAction, updatePortalProfileAction } from "@/actions/customer-portal";
import { portalAccounts, requirePortalAccount } from "@/lib/customer-portal/access";
import { portalIdentity } from "@/lib/customer-portal/identity";
import { paymentLabels } from "@/lib/customer-portal/payments";
import { portalPageSize, readPortalInvoices, readPortalOrders, readPortalShipments } from "@/lib/customer-portal/read";
import { stripeConfig } from "@/lib/customer-portal/stripe";
import { documentNumber } from "@/lib/document-layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PortalForm } from "./portal-form";

export const dynamic = "force-dynamic";
const tabs = ["orders", "invoices", "shipments", "profile"] as const;
type Tab = typeof tabs[number];
const date = (value: Date | null) => value ? value.toISOString().slice(0, 10) : "—";
const textStatus = (status: string) => status.charAt(0).toUpperCase() + status.slice(1).toLowerCase();
const url = (shop: string, tab: Tab, page = 1) => "/portal?" + new URLSearchParams({ shop, tab, page: String(page) });
type Search = { shop?: string; tab?: Tab; page?: string; checkout?: string };

export default async function CustomerPortal({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const identity = await portalIdentity();
  if (!identity) redirect("/portal/sign-in");
  const accounts = await portalAccounts(prisma, identity);
  const account = search.shop ? accounts.find(({ businessId }) => businessId === search.shop) : accounts[0];
  if (!account) return <Card><CardHeader><CardTitle>Customer access is unavailable</CardTitle></CardHeader>
    <CardContent className="grid gap-3"><p>Ask your seller for an invitation linked to this email.</p>
      {accounts.length > 0 && <Link className="underline" href="/portal">Return to your seller</Link>}
      <form action={signOutPortalAction}><Button variant="outline">Sign out</Button></form>
    </CardContent></Card>;

  const shop = account.businessId;
  const tab = search.tab && tabs.includes(search.tab) ? search.tab : "orders";
  const pageValue = Number(search.page ?? "1");
  const page = Number.isInteger(pageValue) && pageValue >= 1 && pageValue <= 1000 ? pageValue : 1;
  const read = async <T,>(query: (tx: Prisma.TransactionClient) => Promise<T>) =>
    prisma.$transaction(async (tx) => {
      await requirePortalAccount(tx, identity, shop);
      return query(tx);
    }, { isolationLevel: "RepeatableRead" });
  const stripe = stripeConfig();
  const online = stripe?.businessId === shop;
  const acceptNew = online && stripe.acceptNew;
  const dateFormat = date;
  let more = false;
  let content;
  if (tab === "orders") {
    const { warehouse, sales } = await read((tx) => readPortalOrders(tx, account, page));
    more = warehouse.length > portalPageSize || sales.length > portalPageSize;
    content = <Card><CardHeader><CardTitle>Orders</CardTitle></CardHeader>
      <CardContent className="grid gap-5">
        {!warehouse.length && !sales.length && <p>No orders on this page.</p>}
        {warehouse.slice(0, portalPageSize).map((order) => {
          const active = order.lines.reduce((total, line) => total + line.ordered - line.cancelled, 0);
          const done = order.lines.reduce((total, line) => total + line.fulfilled, 0);
          return <article key={order.number} className="grid gap-1 rounded-md border p-4">
            <h3 className="font-medium">Order #{order.number}</h3>
            <p className="text-sm">Confirmed {dateFormat(order.confirmedAt)} · Promised {dateFormat(order.promisedOn)}</p>
            <p className="text-sm">{active === 0 ? "Cancelled" : done >= active ? "Fulfilled" : done ? "Partially fulfilled" : "Awaiting fulfillment"}</p>
            <ul className="text-sm">{order.lines.map((line, index) => <li key={index}>{line.product.name} × {line.ordered - line.cancelled}</li>)}</ul>
          </article>;
        })}
        {sales.slice(0, portalPageSize).map((sale) => <article key={sale.saleNumber} className="grid gap-1 rounded-md border p-4">
          <h3 className="font-medium">Sale #{sale.saleNumber}</h3>
          <p className="text-sm">{dateFormat(sale.saleDate)} · {textStatus(sale.status)}</p>
          <ul className="text-sm">{sale.items.map((item, index) => <li key={index}>
            {item.product.name} × {item.quantity - (item.fulfillmentLine?.cancelled ?? item.cancelledQuantity)}
          </li>)}</ul>
        </article>)}
      </CardContent>
    </Card>;
  } else if (tab === "invoices") {
    const { invoices, payments, more: next } = await read((tx) => readPortalInvoices(tx, account, page));
    more = next;
    content = <>
      {search.checkout === "returned" && <p role="status">You returned from Stripe. Check payment activity for confirmation.</p>}
      {search.checkout === "back" && <p role="status">You returned without confirming here. Resume or cancel any open checkout below.</p>}
      <Card><CardHeader><CardTitle>Invoices</CardTitle></CardHeader><CardContent className="grid gap-4">
        {!invoices.length && <p>No published invoices on this page.</p>}
        {invoices.map((invoice) => {
          const { sale } = invoice;
          const status = sale.status === "CANCELLED" ? "Cancelled" : sale.balanceAmount.lte(0) ? "Paid" :
            sale.paidAmount.gt(0) ? "Part paid" : "Unpaid";
          const href = "/portal/invoices/" + invoice.id + "?" + new URLSearchParams({ shop });
          return <article key={invoice.id} className="grid gap-3 rounded-md border p-4">
            <h3 className="font-medium">{documentNumber("INVOICE", invoice.number)} · {status}</h3>
            <p className="text-sm">Invoice balance {invoice.currency} {sale.balanceAmount.toFixed(2)} · Due {dateFormat(sale.dueDate)}</p>
            <div className="flex flex-wrap gap-3">
              <Button asChild size="sm" variant="outline"><Link href={href} prefetch={false}>View invoice</Link></Button>
              <Button asChild size="sm" variant="outline"><a href={href + "&download=pdf"}>Download PDF</a></Button>
              {acceptNew && invoice.payable && <PortalForm action={payPortalInvoiceAction} label="Pay invoice">
                <input type="hidden" name="shop" value={shop} /><input type="hidden" name="document" value={invoice.id} />
              </PortalForm>}
            </div>
            {sale.balanceAmount.gt(0) && !(acceptNew && invoice.payable) && <p className="text-sm text-muted-foreground">
              Online payment is unavailable for this invoice. Contact your seller for payment options.
            </p>}
          </article>;
        })}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Payment activity</CardTitle></CardHeader><CardContent className="grid gap-4">
        {payments.length === 0 && <p>No payment attempts on this page.</p>}
        {payments.slice(0, portalPageSize).map((payment) => <article key={payment.id} className="grid gap-2 rounded-md border p-4">
          <p className="font-medium">{paymentLabels[payment.status]} · {documentNumber("INVOICE", payment.document.number)}</p>
          <p className="text-sm">{dateFormat(payment.createdAt)} · {payment.currency} {(payment.amountMinor / 100).toFixed(2)}</p>
          {payment.refunds.length > 0 && <p className="text-sm">
            Refunded {payment.currency} {(payment.refunds.reduce((total, refund) => total + refund.amountMinor, 0) / 100).toFixed(2)}
          </p>}
          {payment.status === "OPEN" && online && <PortalForm action={cancelPortalPaymentAction} label="Cancel checkout" outline>
            <input type="hidden" name="shop" value={shop} /><input type="hidden" name="payment" value={payment.id} />
          </PortalForm>}
        </article>)}
      </CardContent></Card>
    </>;
  } else if (tab === "shipments") {
    const { shipments, dropship } = await read((tx) => readPortalShipments(tx, account, page));
    more = shipments.length > portalPageSize || dropship.length > portalPageSize;
    content = <Card><CardHeader><CardTitle>Shipments</CardTitle></CardHeader><CardContent className="grid gap-4">
      {!shipments.length && !dropship.length && <p>No shipments on this page.</p>}
      {shipments.slice(0, portalPageSize).map((row) => row.shipment && <article key={row.number} className="grid gap-1 rounded-md border p-4">
        <h3 className="font-medium">Order #{row.order.number} · Package #{row.number}</h3>
        <p className="text-sm">{row.status === "DELIVERED" ? "Delivered" : row.items.some(({ delivered }) => delivered > 0)
          ? "Partially delivered" : "Shipped"} · {dateFormat(row.shipment.shippedOn)}</p>
        <p className="break-words text-sm">{row.shipment.carrier} · Tracking {row.shipment.tracking}</p>
        {row.shipment.lastDeliveryOn && <p className="text-sm">Latest delivery {dateFormat(row.shipment.lastDeliveryOn)}</p>}
      </article>)}
      {dropship.slice(0, portalPageSize).map((row) => <article key={row.id} className="grid gap-1 rounded-md border p-4">
        <h3 className="font-medium">Sale #{row.line.sale.saleNumber} · Shipment</h3>
        <p className="text-sm">{row.delivered === row.quantity ? "Delivered" : row.shortQuantity ? "Delivery exception" :
          row.delivered ? "Partially delivered" : "Shipped"} · {dateFormat(row.dispatchedAt)}</p>
        <p className="break-words text-sm">{row.carrier} · Tracking {row.tracking}</p>
      </article>)}
    </CardContent></Card>;
  } else {
    content = <Card><CardHeader><CardTitle>Profile</CardTitle></CardHeader><CardContent className="grid gap-4">
      <p className="text-sm">Verified email · {account.email}</p>
      <PortalForm action={updatePortalProfileAction} label="Save profile">
        <input type="hidden" name="shop" value={shop} />
        <label className="grid w-full gap-1 text-sm">Display name
          <Input name="displayName" maxLength={80} defaultValue={account.displayName} />
        </label>
      </PortalForm>
    </CardContent></Card>;
  }

  return <>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">{account.party.business.name}</h1>
        <p className="text-sm text-muted-foreground">{account.displayName || account.party.name}</p></div>
      <form action={signOutPortalAction}><Button variant="outline" size="sm">Sign out</Button></form>
    </div>
    {accounts.length > 1 && <nav aria-label="Sellers" className="flex flex-wrap gap-2">
      {accounts.map((seller) => <Button key={seller.businessId} asChild size="sm" variant={seller.businessId === shop ? "default" : "outline"}>
        <a href={url(seller.businessId, tab)}>{seller.party.business.name}</a>
      </Button>)}
    </nav>}
    <nav aria-label="Customer portal sections" className="flex flex-wrap gap-2">{tabs.map((item) =>
      <Button key={item} asChild variant={tab === item ? "default" : "outline"} size="sm">
        <a href={url(shop, item)} aria-current={tab === item ? "page" : undefined}>{textStatus(item)}</a>
      </Button>)}
    </nav>
    {content}
    {tab !== "profile" && (page > 1 || more) && <nav aria-label="Results pages" className="flex gap-4 text-sm">
      {page > 1 && <a className="underline" href={url(shop, tab, page - 1)}>Previous page</a>}
      {more && page < 1000 && <a className="underline" href={url(shop, tab, page + 1)}>Next page</a>}
    </nav>}
  </>;
}

