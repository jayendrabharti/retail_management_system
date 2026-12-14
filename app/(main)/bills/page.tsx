"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useCurrentBusiness } from "@/providers/BusinessProvider";
import { useWorkflowWrite } from "@/lib/use-workflow-write";
import { documentSourceUrl } from "@/lib/document-layout";
import { InitialTagFields, ReportingTagLink } from "@/components/reporting-tag-fields";
import { readOptionalTagFields } from "@/lib/reporting-tags";
import { SaleFormulaPanel } from "./formula-panel";
import {
  cancelDropshipDemandAction, createDropshipPurchaseAction, createMixedSaleAction,
  getMixedCommercialViewAction, recordCommercialPaymentAction, recordSupplierUpdateAction,
} from "@/actions/dropship";

type View = NonNullable<Awaited<ReturnType<typeof getMixedCommercialViewAction>>["data"]>;
type Sale = View["sales"][number];
type Line = Sale["items"][number];
type Purchase = Line["dropshipLines"][number];
type Scope = { view: View; warehouseId: string; refresh: () => void };
const select = "border-input bg-background h-9 min-w-0 rounded-md border px-3 text-sm";
const price = "[0-9]{1,8}(\\.[0-9]{1,2})?";
const read = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const unassigned = (line: Line) => line.quantity - line.cancelledQuantity
  - line.dropshipLines.reduce((sum, row) => sum + row.ordered - row.released, 0);
const sum = (line: Line, field: "dispatched" | "delivered") => line.dropshipLines.reduce((total, row) => total + row[field], 0);

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1 text-sm font-medium">{label}{children}</label>;
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="grid gap-3">{children}</CardContent></Card>;
}

function paymentStatus(total: string | null, paid: string | null, balance: string | null) {
  if (Number(total) === 0) return "No balance";
  if (Number(balance) === 0) return "Paid";
  return Number(paid) > 0 ? "Partially paid" : "Unpaid";
}

function NewSale({ view, warehouseId, refresh }: Scope) {
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState(1);
  const { run, pending } = useWorkflowWrite(refresh);
  const addresses = view.customers.find((item) => item.id === customer)?.addresses ?? [];
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const modes = values.getAll("mode");
    const quantities = values.getAll("quantity");
    const prices = values.getAll("unitPrice");
    const discounts = values.getAll("discount");
    const tax = values.getAll("taxRate");
    void run({
      warehouseId, customerId: customer, addressId: read(values, "address") || undefined,
      dueDate: read(values, "dueDate") || undefined,
      tagValueIds: readOptionalTagFields(values, "SALE"),
      lines: values.getAll("product").map((product, index) => ({
        productId: String(product), mode: modes[index] as "WAREHOUSE" | "DROPSHIP", quantity: Number(quantities[index]),
        unitPrice: String(prices[index]).trim() || undefined, discount: String(discounts[index]).trim() || undefined,
        taxRate: String(tax[index]).trim() || undefined,
      })),
    }, createMixedSaleAction, "Sale confirmed", () => { form.reset(); setCustomer(""); setLines(1); });
  }
  return <Panel title="New sale">
    {!view.customers.length || !view.products.length
      ? <p className="text-muted-foreground text-sm">An active customer and product are needed to create a sale. <Link className="underline" href="/parties">Manage parties</Link></p>
      : <form className="grid gap-3" onSubmit={submit}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Customer"><select className={select} required value={customer} onChange={(event) => setCustomer(event.target.value)}>
            <option value="">Select a customer</option>{view.customers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></Field>
          <Field label="Shipping address"><select className={select} name="address" key={customer}>
            <option value="">Required for dropship lines</option>{addresses.map((item) => <option key={item.id} value={item.id}>{item.line1}, {item.city} {item.zipCode}</option>)}
          </select></Field>
          <Field label="Invoice due date"><Input name="dueDate" type="date" /></Field>
        </div>
        {Array.from({ length: lines }, (_, index) => <fieldset key={index} className="rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">Line {index + 1}</legend>
          <div className="grid gap-2 md:grid-cols-3">
            <Field label="Sale product"><select name="product" className={select} required>
              <option value="">Select a product</option>{view.products.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.sku}) · {item.sellingPrice}</option>)}
            </select></Field>
            <Field label="Fulfillment mode"><select className={select} name="mode" defaultValue={index ? "DROPSHIP" : "WAREHOUSE"}>
              <option value="WAREHOUSE">Warehouse</option><option value="DROPSHIP">Supplier dropship</option>
            </select></Field>
            <Field label="Sale quantity"><Input name="quantity" type="number" min="1" step="1" max="1000000" required /></Field>
            <Field label="Sale unit price"><Input name="unitPrice" inputMode="decimal" pattern={price} placeholder="Catalog price" /></Field>
            <Field label="Sale discount %"><Input name="discount" inputMode="decimal" pattern={price} placeholder="Catalog default" /></Field>
            <Field label="Sale tax %"><Input name="taxRate" inputMode="decimal" pattern={price} placeholder="Catalog default" /></Field>
          </div>
        </fieldset>)}
        <InitialTagFields target="SALE" />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={pending || lines === 30} onClick={() => setLines(lines + 1)}>Add sale line</Button>
          {lines > 1 && <Button type="button" variant="outline" disabled={pending} onClick={() => setLines(lines - 1)}>Remove last line</Button>}
          <Button disabled={pending}>Confirm sale</Button>
        </div>
      </form>}
  </Panel>;
}

function Payment({ documentId, document, warehouseId, refresh }: {
  documentId: string; document: "sale" | "purchase"; warehouseId: string; refresh: () => void;
}) {
  const { run, pending } = useWorkflowWrite(refresh);
  return <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
    event.preventDefault();
    const form = event.currentTarget;
    void run({ warehouseId, documentId, document, amount: read(new FormData(form), "amount") },
      recordCommercialPaymentAction, "Cash payment recorded", () => form.reset());
  }}>
    <Field label={document === "sale" ? "Customer cash payment" : "Supplier cash payment"}><Input name="amount" inputMode="decimal" pattern={price} required /></Field>
    <Button size="sm" disabled={pending} variant="outline">Record payment</Button>
  </form>;
}

function PurchaseForm({ line, view, warehouseId, refresh }: Scope & { line: Line }) {
  const { run, pending } = useWorkflowWrite(refresh);
  return <form className="grid gap-2 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={(event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    void run({ warehouseId, lineId: line.id, supplierId: read(values, "supplier"), quantity: Number(read(values, "quantity")),
      unitCost: read(values, "cost"), taxRate: read(values, "tax") || undefined, discount: read(values, "discount") || undefined,
      tagValueIds: readOptionalTagFields(values, "PURCHASE") },
    createDropshipPurchaseAction, "Linked dropship PO created", () => form.reset());
  }}>
    <Field label="Supplier"><select name="supplier" className={select} required>
      <option value="">Select a supplier</option>{view.suppliers.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
    </select></Field>
    <Field label="Purchase quantity"><Input name="quantity" type="number" min="1" max={unassigned(line)} step="1" required /></Field>
    <Field label="Supplier unit cost"><Input name="cost" inputMode="decimal" pattern={price} defaultValue={line.suggestedCost ?? ""} required /></Field>
    <Field label="Supplier discount %"><Input name="discount" inputMode="decimal" pattern={price} placeholder="0" /></Field>
    <Field label="Supplier tax %"><Input name="tax" inputMode="decimal" pattern={price} placeholder="Product tax" /></Field>
    <InitialTagFields target="PURCHASE" />
    <Button className="self-end" disabled={pending || view.suppliers.length === 0}>Create dropship PO</Button>
    {!view.suppliers.length && <p className="text-sm text-muted-foreground">This business has no active supplier records.</p>}
  </form>;
}

const changes = { confirm: "Confirm quantity", dispatch: "Record dispatch", deliver: "Record delivery", short: "Report short shipment", cancel: "Release supplier quantity" } as const;
type Change = keyof typeof changes;

function SupplierUpdates({ purchase, warehouseId, refresh }: { purchase: Purchase; warehouseId: string; refresh: () => void }) {
  const [change, setChange] = useState<Change | "">("");
  const { run, pending } = useWorkflowWrite(refresh);
  const open = purchase.ordered - purchase.released;
  const shipmentOptions = purchase.shipments.filter((item) => item.quantity > item.delivered + item.shortQuantity);
  const options: Change[] = [];
  if (open > purchase.confirmed) options.push("confirm");
  if (purchase.confirmed > purchase.dispatched) options.push("dispatch");
  if (shipmentOptions.length) options.push("deliver");
  if (shipmentOptions.length || open > purchase.dispatched) options.push("short");
  if (open > purchase.dispatched) options.push("cancel");
  if (!options.length) return null;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!change) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const base = { warehouseId, lineId: purchase.id, quantity: Number(read(values, "quantity")), reference: read(values, "reference") };
    const shipmentId = read(values, "shipment");
    const payload = change === "dispatch" ? { ...base, change, carrier: read(values, "carrier"), tracking: read(values, "tracking") }
      : change === "deliver" ? { ...base, change, shipmentId }
      : change === "short" ? { ...base, change, shipmentId: shipmentId || undefined, reason: read(values, "reason") }
      : change === "cancel" ? { ...base, change, reason: read(values, "reason") } : { ...base, change };
    void run(payload, recordSupplierUpdateAction, "Supplier update recorded", () => { form.reset(); setChange(""); });
  }
  return <form className="grid gap-2 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={submit}>
    <Field label="Supplier action"><select className={select} value={change} onChange={(event) => setChange(event.target.value as Change | "")} required>
      <option value="">Select an action</option>{options.map((item) => <option key={item} value={item}>{changes[item]}</option>)}
    </select></Field>
    {change && <>
      <Field label="Update quantity"><Input name="quantity" type="number" min="1" step="1" required /></Field>
      <Field label="Supplier update reference"><Input name="reference" maxLength={80} required placeholder="Supplier note or event ID" /></Field>
      {change === "dispatch" && <>
        <Field label="Carrier"><Input name="carrier" required maxLength={80} /></Field>
        <Field label="Tracking number"><Input name="tracking" required maxLength={80} /></Field>
      </>}
      {(change === "deliver" || change === "short") && <Field label="Shipment"><select className={select} name="shipment" required={change === "deliver" || open === purchase.dispatched}>
        <option value="">{change === "short" && open > purchase.dispatched ? "Before dispatch" : "Select a shipment"}</option>
        {shipmentOptions.map((item) => <option key={item.id} value={item.id}>{item.tracking} · {item.quantity - item.delivered - item.shortQuantity} pending</option>)}
      </select></Field>}
      {(change === "short" || change === "cancel") && <Field label="Reason"><Input name="reason" minLength={3} maxLength={300} required /></Field>}
    </>}
    <Button className="self-end" size="sm" disabled={pending || !change || !options.includes(change)}>{change ? changes[change] : "Save supplier update"}</Button>
  </form>;
}

function PurchaseDetail({ purchase, view, warehouseId, refresh }: Scope & { purchase: Purchase }) {
  const history = view.events.filter((event) => event.entityId === purchase.id);
  const committed = purchase.ordered - purchase.released;
  const toConfirm = committed - purchase.confirmed;
  const toDispatch = purchase.confirmed - purchase.dispatched;
  const inTransit = purchase.dispatched - purchase.delivered;
  const awaitingDelivery = committed - purchase.delivered;
  const orderStatus = committed === 0 ? "Cancelled" : toConfirm === 0 ? "Confirmed" : purchase.confirmed ? "Partially confirmed" : "Ordered";
  const fulfillmentStatus = committed === 0 ? "Cancelled" : awaitingDelivery === 0 ? "Delivered" : purchase.delivered ? "Partially delivered" : inTransit > 0 ? "In transit" : "Awaiting dispatch";
  return <article className="grid gap-2 rounded-md border p-3">
    <h4 className="font-medium">Dropship PO #{purchase.purchaseNumber} · {purchase.supplier || "Supplier"}</h4>
    <ReportingTagLink target="PURCHASE" recordId={purchase.purchaseId} />
    {view.isAdmin && <Button asChild size="sm" variant="outline" className="justify-self-start">
      <Link href={documentSourceUrl("PURCHASE_ORDER", warehouseId, "PURCHASE", purchase.purchaseId)}>Purchase order document</Link>
    </Button>}
    <p className="text-sm">Order {orderStatus} · Fulfillment {fulfillmentStatus}{purchase.billed !== null && " · Payment " + paymentStatus(purchase.billed, purchase.paid, purchase.payable)}</p>
    <p className="text-sm">Ordered {purchase.ordered} · Confirmed {purchase.confirmed} · Dispatched {purchase.dispatched} · Delivered {purchase.delivered} · Released {purchase.released}</p>
    <p className="text-muted-foreground text-sm">To confirm {toConfirm} · To dispatch {toDispatch} · In transit {inTransit} · Outstanding {awaitingDelivery}</p>
    {purchase.unitCost !== null && <p className="text-sm tabular-nums">Unit cost {purchase.unitCost} · Quoted {purchase.quotedTotal} · Billed {purchase.billed} · Paid {purchase.paid} · Payable {purchase.payable}</p>}
    {purchase.shipments.length > 0 && <ul className="grid gap-1 text-sm" aria-label="Shipments">{purchase.shipments.map((shipment) => <li key={shipment.id}>
      {shipment.carrier} · {shipment.tracking} · Sent {shipment.quantity} · Delivered {shipment.delivered} · Short {shipment.shortQuantity} · In transit {shipment.quantity - shipment.delivered - shipment.shortQuantity}
    </li>)}</ul>}
    {view.canReceive && <SupplierUpdates purchase={purchase} warehouseId={warehouseId} refresh={refresh} />}
    {view.isAdmin && Number(purchase.payable) > 0 && <Payment documentId={purchase.purchaseId} document="purchase" warehouseId={warehouseId} refresh={refresh} />}
    {history.length > 0 && <details className="text-sm"><summary>Supplier update history</summary><ul>
      {history.map((event) => <li key={event.operationId}>{new Date(event.createdAt).toLocaleString()} · {event.change} {event.quantity} · {event.reference}{event.reason && " · " + event.reason}</li>)}
    </ul></details>}
  </article>;
}

function DemandCancellation({ line, warehouseId, refresh }: { line: Line; warehouseId: string; refresh: () => void }) {
  const { run, pending } = useWorkflowWrite(refresh);
  return <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    void run({ warehouseId, lineId: line.id, quantity: Number(read(values, "quantity")), reason: read(values, "reason") },
      cancelDropshipDemandAction, "Sale quantity cancelled", () => form.reset());
  }}>
    <Field label="Cancel sale quantity"><Input name="quantity" type="number" step="1" min="1" max={unassigned(line)} required className="w-28" /></Field>
    <Field label="Cancellation reason"><Input name="reason" minLength={3} maxLength={300} required /></Field>
    <Button size="sm" variant="outline" disabled={pending}>Cancel unassigned units</Button>
  </form>;
}

function SaleCard({ sale, purchasing, view, warehouseId, refresh }: Scope & { sale: Sale; purchasing: boolean }) {
  const lines = purchasing ? sale.items.filter((line) => line.fulfillmentMode === "DROPSHIP") : sale.items;
  const incomplete = sale.items.some((line) => line.fulfillmentLine
    ? line.quantity > line.fulfillmentLine.fulfilled + line.fulfillmentLine.cancelled
    : line.quantity > sum(line, "delivered") + line.cancelledQuantity);
  const fulfilled = sale.items.reduce((count, line) => count + (line.fulfillmentLine?.fulfilled ?? sum(line, "delivered")), 0);
  return <Panel title={"Sale #" + sale.saleNumber}>
    {!purchasing && <ReportingTagLink target="SALE" recordId={sale.id} />}
    {!purchasing && view.isAdmin && <div className="flex flex-wrap gap-2">
      <Button asChild size="sm" variant="outline"><Link href={documentSourceUrl("SALES_ORDER", warehouseId, "SALE", sale.id)}>Sales order document</Link></Button>
      <Button asChild size="sm" variant="outline"><Link href={documentSourceUrl("INVOICE", warehouseId, "SALE", sale.id)}>Invoice document</Link></Button>
    </div>}
    <p className="text-sm">Order {sale.status === "CANCELLED" ? "Cancelled" : "Confirmed"} · Fulfillment {incomplete ? (fulfilled ? "Partial" : "Open") : "Closed"}{sale.total !== null && " · Payment " + paymentStatus(sale.total, sale.paid, sale.balance)}</p>
    {sale.dueDate && <p className="text-sm">Invoice due {new Date(sale.dueDate).toISOString().slice(0, 10)}</p>}
    {sale.collectionReviewRequestedAt && <p className="text-sm font-medium">Collection review requested</p>}
    {sale.party && <p className="text-sm">Customer {sale.party.name}{sale.shipTo && " · Ship to " + sale.shipTo}</p>}
    {sale.total !== null && <p className="text-sm tabular-nums">Sale total {sale.total} · Paid {sale.paid} · Receivable {sale.balance}</p>}
    {!purchasing && view.isAdmin && Number(sale.balance) > 0 && <Payment documentId={sale.id} document="sale" warehouseId={warehouseId} refresh={refresh} />}
    {!purchasing && view.isAdmin && <SaleFormulaPanel saleId={sale.id} warehouseId={warehouseId} />}
    {lines.map((line) => <section key={line.id} className="grid gap-2 border-t pt-3">
      <h3 className="font-medium">{line.product.name} · {line.fulfillmentMode === "WAREHOUSE" ? "Warehouse" : "Supplier dropship"}</h3>
      {line.fulfillmentLine ? <>
        <p className="text-sm">Ordered {line.quantity} · Allocated {line.fulfillmentLine.allocated} · Dispatched {line.fulfillmentLine.fulfilled} · Cancelled {line.fulfillmentLine.cancelled} · Outstanding {line.quantity - line.fulfillmentLine.fulfilled - line.fulfillmentLine.cancelled} · Unallocated {line.quantity - line.fulfillmentLine.allocated - line.fulfillmentLine.fulfilled - line.fulfillmentLine.cancelled}</p>
        <Button variant="outline" size="sm" className="justify-self-start" asChild>
          <Link prefetch={false} href={"/inventory/orders?warehouse=" + encodeURIComponent(warehouseId)}>Warehouse order #{line.fulfillmentLine.order.number}</Link>
        </Button>
      </> : <>
        <p className="text-sm">Ordered {line.quantity} · Dispatched {sum(line, "dispatched")} · Delivered {sum(line, "delivered")} · Cancelled {line.cancelledQuantity} · Outstanding {line.quantity - sum(line, "delivered") - line.cancelledQuantity} · Unassigned {unassigned(line)}</p>
        {purchasing && view.canReceive && unassigned(line) > 0 && <PurchaseForm line={line} view={view} warehouseId={warehouseId} refresh={refresh} />}
        {!purchasing && view.isAdmin && unassigned(line) > 0 && <DemandCancellation line={line} warehouseId={warehouseId} refresh={refresh} />}
        {purchasing ? line.dropshipLines.map((purchase) => <PurchaseDetail key={purchase.id} purchase={purchase} view={view} warehouseId={warehouseId} refresh={refresh} />)
          : line.dropshipLines.length > 0 && <p className="text-sm">Linked supplier POs {line.dropshipLines.map((purchase) => "#" + purchase.purchaseNumber).join(", ")}</p>}
      </>}
    </section>)}
  </Panel>;
}

export default function BillsPage() {
  const { businessId } = useCurrentBusiness();
  if (!businessId) return <main><h1 className="text-2xl font-semibold">Billing</h1><p>Select a business in the sidebar.</p></main>;
  return <Billing key={businessId} />;
}

function Billing() {
  const [warehouse, setWarehouse] = useState<string>();
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [purchasing, setPurchasing] = useState(false);
  const refresh = useCallback(() => { setLoading(true); setVersion((value) => value + 1); }, []);
  useEffect(() => {
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => { window.removeEventListener("focus", refresh); window.removeEventListener("pageshow", refresh); };
  }, [refresh]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    getMixedCommercialViewAction(warehouse).then((result) => {
      if (active) { setError(result.error ?? ""); setView(result.data); }
    }).catch(() => {
      if (active) { setView(null); setError("Billing data could not be loaded. Refresh and try again."); }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [warehouse, version]);
  const sales = view?.sales.filter((sale) => !purchasing || sale.items.some((line) => line.fulfillmentMode === "DROPSHIP")) ?? [];
  return <main className="mx-auto grid w-full max-w-6xl gap-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-semibold">Billing</h1>
      {view?.isAdmin && <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline"><Link href="/bills/channels">Channels</Link></Button>
        <Button asChild variant="outline"><Link href="/bills/documents">Documents</Link></Button>
        <Button asChild variant="outline"><Link href="/analytics?view=assign&target=CREDIT">Return credits</Link></Button>
      </div>}
    </div>
    <div className="flex flex-wrap items-end gap-3">
      {view && view.warehouses.length > 0 && <Field label="Billing warehouse"><select className={select} value={warehouse ?? ""} disabled={loading}
        onChange={(event) => { setLoading(true); setWarehouse(event.target.value || undefined); }}>
        <option value="">Select a warehouse</option>{view.warehouses.map((item) => <option value={item.id} key={item.id}>{item.name} ({item.code})</option>)}
      </select></Field>}
      <Button type="button" variant="outline" onClick={refresh}>Refresh</Button>
      {error && warehouse && <Button type="button" variant="outline" onClick={() => setWarehouse(undefined)}>Choose another warehouse</Button>}
    </div>
    {loading && <p role="status" className="text-muted-foreground">Loading billing…</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {view && !loading && !view.warehouseId && <p>{view.warehouses.length ? "Choose a warehouse to view sales and supplier orders." : "You have no warehouse grants."}</p>}
    {view && view.warehouseId && <div hidden={loading} key={view.warehouseId}>
      <nav aria-label="Billing views" className="mb-4 flex flex-wrap gap-2">
        <Button type="button" aria-pressed={!purchasing} variant={!purchasing ? "default" : "outline"} onClick={() => setPurchasing(false)}>Sales</Button>
        <Button type="button" aria-pressed={purchasing} variant={purchasing ? "default" : "outline"} onClick={() => setPurchasing(true)}>Supplier purchasing</Button>
      </nav>
      <div className="grid gap-4">
        {!purchasing && view.canCreate && <NewSale view={view} warehouseId={view.warehouseId} refresh={refresh} />}
        {!sales.length && <p className="text-muted-foreground">{purchasing ? "No dropship sale lines in this warehouse." : "No new sales in this warehouse."}</p>}
        {sales.map((sale) => <SaleCard key={sale.id} sale={sale} view={view} warehouseId={view.warehouseId!} refresh={refresh} purchasing={purchasing} />)}
      </div>
    </div>}
  </main>;
}
