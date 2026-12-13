"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useWorkflowWrite } from "@/lib/use-workflow-write";
import { documentSourceUrl } from "@/lib/document-layout";
import { InitialTagFields, ReportingTagLink } from "@/components/reporting-tag-fields";
import { readOptionalTagFields } from "@/lib/reporting-tags";
import { useCurrentBusiness } from "@/providers/BusinessProvider";
import {
  allocateAvailableStockAction, confirmFulfillmentOrderAction, createReplenishmentOrderAction,
  getOrderWorkflowAction, postReplenishmentReceiptAction, previewOrderAllocationAction,
  updateFulfillmentLineAction, updatePromisedDateAction,
} from "@/actions/order-workflow";

type View = NonNullable<Awaited<ReturnType<typeof getOrderWorkflowAction>>["data"]>;
type Order = View["orders"][number];
type OrderLine = Order["lines"][number];
type Purchase = View["purchases"][number];
type Plan = NonNullable<Awaited<ReturnType<typeof previewOrderAllocationAction>>["data"]>;
const selectStyle = "border-input bg-background h-9 min-w-0 rounded-md border px-3 text-sm";
const open = (line: OrderLine) => line.ordered - line.fulfilled - line.cancelled;
const outstanding = (line: OrderLine) => open(line) - line.allocated;
const read = (data: FormData, name: string) => String(data.get(name) ?? "");
const dateText = (date: Date | null) => date?.toISOString().slice(0, 10) ?? "";

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent>{children}</CardContent></Card>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1 text-sm font-medium">{label}{children}</label>;
}

function Products({ products }: { products: View["products"] }) {
  return <><option value="">Select a product</option>
    {products.map((item) => <option value={item.id} key={item.id}>{item.name} ({item.sku})</option>)}</>;
}

function NewOrder({ view, warehouseId, replenishment, refresh }: {
  view: View; warehouseId: string; replenishment: boolean; refresh: () => void;
}) {
  const [lineCount, setLineCount] = useState(1);
  const { pending, run } = useWorkflowWrite(refresh);
  const title = replenishment ? "New replenishment order" : "New fulfillment order";
  const parties = view.parties.filter((item) => item.type === "BOTH" || item.type === (replenishment ? "SUPPLIER" : "CUSTOMER"));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const quantities = data.getAll("quantity");
    const lines = data.getAll("product").map((item, index) => ({ productId: String(item), quantity: Number(quantities[index]) }));
    const party = read(data, "party") || undefined;
    const tagValueIds = readOptionalTagFields(data, replenishment ? "REPLENISHMENT_ORDER" : "FULFILLMENT_ORDER");
    const reset = () => { form.reset(); setLineCount(1); };
    if (replenishment) {
      void run({ warehouseId, lines, supplierId: party, tagValueIds }, createReplenishmentOrderAction, "Replenishment order opened", reset);
    } else {
      void run({ warehouseId, lines, customerId: party, promisedOn: read(data, "promised") || undefined, tagValueIds },
        confirmFulfillmentOrderAction, "Order confirmed", reset);
    }
  }

  return <Panel title={title}>
    {view.products.length === 0 ? <p className="text-muted-foreground text-sm">Add a tracked product to this business first.</p> :
      <form onSubmit={submit} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          {view.isAdmin && <Field label={replenishment ? "Supplier (optional)" : "Customer (optional)"}>
            <select name="party" className={selectStyle}><option value="">None</option>
              {parties.map((party) => <option key={party.id} value={party.id}>{party.name}</option>)}
            </select>
          </Field>}
          {!replenishment && <Field label="Promised date"><Input type="date" name="promised" /></Field>}
        </div>
        {Array.from({ length: lineCount }, (_, index) => <div className="grid gap-3 sm:grid-cols-[1fr_10rem]" key={index}>
          <Field label={lineCount === 1 ? "Product" : `Product ${index + 1}`}>
            <select name="product" className={selectStyle} required><Products products={view.products} /></select>
          </Field>
          <Field label={lineCount === 1 ? "Ordered quantity" : `Ordered quantity ${index + 1}`}>
            <Input name="quantity" type="number" min={1} max={1_000_000} step={1} required />
          </Field>
        </div>)}
        <InitialTagFields target={replenishment ? "REPLENISHMENT_ORDER" : "FULFILLMENT_ORDER"} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={pending || lineCount >= Math.min(30, view.products.length)} onClick={() => setLineCount(lineCount + 1)}>Add line</Button>
          {lineCount > 1 && <Button type="button" variant="outline" disabled={pending} onClick={() => setLineCount(lineCount - 1)}>Remove last line</Button>}
          <Button disabled={pending}>{replenishment ? "Open replenishment order" : "Confirm order"}</Button>
        </div>
      </form>}
  </Panel>;
}

function Preview({ plan }: { plan: Plan }) {
  return <div className="bg-muted/50 space-y-1 rounded-md border p-3 text-sm" role="status">
    <p>On hand {plan.onHand} · Available now {plan.available} · Incoming in this preview {plan.incoming}</p>
    {plan.allocations.length > 0
      ? <ul className="list-disc pl-5">{plan.allocations.map((row) => <li key={row.lineId}>Order #{row.orderNumber} gets {row.quantity}</li>)}</ul>
      : <p>No eligible orders would be allocated stock.</p>}
    <p>Available after allocation {plan.availableAfter}</p>
  </div>;
}

function ReviewAllocation({ view, warehouseId, refresh }: { view: View; warehouseId: string; refresh: () => void }) {
  const [product, setProduct] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const { pending, run } = useWorkflowWrite(refresh);
  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPlan(null);
    setPreviewing(true);
    try {
      const result = await previewOrderAllocationAction({ warehouseId, productId: product });
      if (result.error) toast.error(result.error);
      else setPlan(result.data);
    } catch { toast.error("The allocation preview could not be loaded."); }
    finally { setPreviewing(false); }
  }
  return <Panel title="Allocation preview">
    <form onSubmit={preview} className="grid gap-3">
      <Field label="Product to preview"><select className={selectStyle} value={product} disabled={previewing || pending}
        onChange={(event) => { setProduct(event.target.value); setPlan(null); }} required><Products products={view.products} /></select></Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={previewing || pending || !product}>Preview FIFO</Button>
        {view.canPack && <Button type="button" disabled={pending || previewing || !product}
          onClick={() => run({ warehouseId, productId: product }, allocateAvailableStockAction, "FIFO allocation checked", () => setPlan(null))}>
          Allocate available stock
        </Button>}
      </div>
      {plan && <Preview plan={plan} />}
    </form>
  </Panel>;
}

const changes = {
  dispatch: "Dispatch", cancel: "Cancel units", release: "Release allocation", resume: "Resume FIFO", override: "Override FIFO",
} as const;
type Change = keyof typeof changes;

function LineOperations({ line, warehouseId, isAdmin, refresh }: {
  line: OrderLine; warehouseId: string; isAdmin: boolean; refresh: () => void;
}) {
  const [selected, setSelected] = useState<Change | "">("");
  const { pending, run } = useWorkflowWrite(refresh);
  const lineId = line.id;
  const available = Math.max(0, open(line) - line.packed);
  const unclaimed = Math.max(0, line.allocated - line.packed);
  const options: Change[] = available > 0 ? ["cancel"] : [];
  if (unclaimed > 0) options.push("dispatch", "release");
  if (line.onHold) options.push("resume");
  else if (isAdmin && outstanding(line) > 0) options.push("override");
  if (!open(line) || !options.length) return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const base = { warehouseId, lineId };
    const quantity = Number(read(data, "quantity"));
    const change = selected;
    const payload = change === "resume" ? { ...base, change }
      : change === "override" ? { ...base, change, quantity, reason: read(data, "reason") }
      : { ...base, change, quantity };
    void run(payload, updateFulfillmentLineAction, "Order line updated", () => { form.reset(); setSelected(""); });
  }

  const max = selected === "cancel" ? available : selected === "override" ? outstanding(line) : unclaimed;
  return <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
    <Field label="Line action"><select className={selectStyle} value={selected} onChange={(event) => setSelected(event.target.value as Change | "")} required>
      <option value="">Select an action</option>{options.map((option) => <option key={option} value={option}>{changes[option]}</option>)}
    </select></Field>
    {selected && selected !== "resume" && <Field label="Quantity">
      <Input key={selected} name="quantity" type="number" min={1} max={max} step={1} required className="w-28" />
    </Field>}
    {selected === "override" && <Field label="Override reason"><Input name="reason" minLength={3} maxLength={300} required /></Field>}
    <Button size="sm" disabled={pending || !selected || !options.includes(selected)}>{selected ? changes[selected] : "Apply action"}</Button>
  </form>;
}

function OrderCard({ order, view, warehouseId, refresh }: {
  order: Order; view: View; warehouseId: string; refresh: () => void;
}) {
  const { pending, run } = useWorkflowWrite(refresh);
  const hasOpen = order.lines.some((line) => open(line) > 0);
  const shipped = order.lines.some((line) => line.fulfilled > 0);
  const hasShortage = order.lines.some((line) => outstanding(line) > 0);
  const orderStatus = hasOpen ? "Confirmed" : shipped ? "Closed" : "Cancelled";
  const fulfillment = !hasOpen ? (shipped ? "Finished" : "Cancelled")
    : shipped ? "Partially dispatched" : hasShortage ? "Awaiting stock" : "Ready to dispatch";
  return <Panel title={`Fulfillment order #${order.number}`}>
    <div className="grid gap-3">
      <ReportingTagLink target="FULFILLMENT_ORDER" recordId={order.id} />
      <p className="text-muted-foreground text-sm">Order {orderStatus} · Fulfillment {fulfillment} · Payment {order.payment === "UNBILLED" ? "Unbilled" : order.payment}</p>
      <p className="text-sm">Confirmed {new Date(order.confirmedAt).toLocaleDateString()} · Promised {dateText(order.promisedOn) || "No date set"}{order.customer?.name ? ` · ${order.customer.name}` : ""}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" asChild>
          <Link prefetch={false} href={`/inventory/packing?warehouse=${encodeURIComponent(warehouseId)}&order=${encodeURIComponent(order.id)}`}>Packing &amp; shipments</Link>
        </Button>
        {view.isAdmin && <Button size="sm" variant="outline" asChild>
          <Link href={documentSourceUrl("SALES_ORDER", warehouseId, "FULFILLMENT_ORDER", order.id)}>Sales order document</Link>
        </Button>}
      </div>
      {hasOpen && view.canPack && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        const date = read(new FormData(event.currentTarget), "promised");
        void run({ warehouseId, orderId: order.id, promisedOn: date || null }, updatePromisedDateAction, "Promised date saved");
      }}>
        <Field label="Update promised date"><Input key={dateText(order.promisedOn)} type="date" name="promised" defaultValue={dateText(order.promisedOn)} /></Field>
        <Button size="sm" variant="outline" disabled={pending}>Save date</Button>
      </form>}
      {order.lines.map((line) => <section key={line.id} className="grid gap-2 rounded-md border p-3">
        <h3 className="font-medium">{line.product.name} <span className="text-muted-foreground text-sm">{line.product.sku}</span></h3>
        <p className="text-sm tabular-nums">Ordered {line.ordered} · Cancelled {line.cancelled} · Fulfilled {line.fulfilled} · Allocated {line.allocated} · Outstanding {outstanding(line)}{line.packed > 0 && ` · Packed ${line.packed}`}</p>
        {line.onHold && open(line) > 0 && <p className="text-muted-foreground text-sm">On allocation hold. Resume FIFO to allocate more stock.</p>}
        {view.canPack && <LineOperations line={line} warehouseId={warehouseId} isAdmin={view.isAdmin} refresh={refresh} />}
        {line.events.length > 0 && <details className="text-sm"><summary className="cursor-pointer font-medium">Allocation history</summary>
          <ul className="mt-1 space-y-1">{line.events.map((event) => <li key={event.id}>
            {new Date(event.createdAt).toLocaleString()} · {event.kind} · {event.quantity}{event.reason ? ` · ${event.reason}` : ""}
          </li>)}</ul>
        </details>}
      </section>)}
    </div>
  </Panel>;
}

function ReceiptForm({ line, warehouseId, refresh }: {
  line: Purchase["lines"][number]; warehouseId: string; refresh: () => void;
}) {
  const [quantity, setQuantity] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const { pending, run } = useWorkflowWrite(refresh);
  const remaining = line.ordered - line.received;
  async function preview(form: HTMLFormElement | null) {
    if (!form?.reportValidity()) return;
    setPreviewing(true);
    setPlan(null);
    try {
      const result = await previewOrderAllocationAction({ warehouseId, productId: line.productId, incoming: Number(quantity) });
      if (result.error) toast.error(result.error);
      else setPlan(result.data);
    } catch { toast.error("The receipt preview could not be loaded."); }
    finally { setPreviewing(false); }
  }
  return <form className="grid gap-2" onSubmit={(event) => {
    event.preventDefault();
    void run({ warehouseId, lineId: line.id, quantity: Number(quantity) }, postReplenishmentReceiptAction,
      "Receipt posted and FIFO checked", () => { setPlan(null); setQuantity(""); });
  }}>
    <div className="flex flex-wrap items-end gap-2">
      <Field label="Receipt quantity"><Input type="number" min={1} max={Math.min(remaining, 1_000_000)} step={1} required
        value={quantity} onChange={(event) => { setQuantity(event.target.value); setPlan(null); }} className="w-32" /></Field>
      <Button type="button" size="sm" variant="outline" disabled={previewing || pending} onClick={(event) => preview(event.currentTarget.form)}>Preview receipt allocation</Button>
      <Button size="sm" disabled={pending || previewing}>Post receipt</Button>
    </div>
    {plan && <Preview plan={plan} />}
  </form>;
}

function PurchaseCard({ order, view, warehouseId, refresh }: {
  order: Purchase; view: View; warehouseId: string; refresh: () => void;
}) {
  const closed = order.lines.every((line) => line.ordered === line.received);
  const received = order.lines.some((line) => line.received > 0);
  return <Panel title={`Replenishment order #${order.number}`}>
    <ReportingTagLink target="REPLENISHMENT_ORDER" recordId={order.id} />
    {view.isAdmin && <Button asChild size="sm" variant="outline" className="justify-self-start">
      <Link href={documentSourceUrl("PURCHASE_ORDER", warehouseId, "REPLENISHMENT_ORDER", order.id)}>Purchase order document</Link>
    </Button>}
    <p className="text-muted-foreground mb-3 text-sm">Receiving {closed ? "Complete" : received ? "Partial" : "Open"} · Payment {order.payment === "UNBILLED" ? "Unbilled" : order.payment}{order.supplier?.name ? ` · ${order.supplier.name}` : ""}</p>
    <div className="grid gap-3">{order.lines.map((line) => {
      const receipts = view.receipts.filter((receipt) => receipt.entityId === order.id && receipt.lineId === line.id);
      return <section className="grid gap-2 rounded-md border p-3" key={line.id}>
        <h3 className="font-medium">{line.product.name} <span className="text-muted-foreground text-sm">{line.product.sku}</span></h3>
        <p className="text-sm tabular-nums">Ordered {line.ordered} · Received {line.received} · Still due {line.ordered - line.received}</p>
        {view.canReceive && line.received < line.ordered && <ReceiptForm line={line} warehouseId={warehouseId} refresh={refresh} />}
        {receipts.length > 0 && <details className="text-sm"><summary className="cursor-pointer font-medium">Receipt history</summary>
          <ul className="mt-1 space-y-1">{receipts.map((receipt) => <li key={receipt.operationId}>{new Date(receipt.createdAt).toLocaleString()} · {receipt.quantity} received</li>)}</ul>
        </details>}
      </section>;
    })}</div>
  </Panel>;
}

export default function OrdersPage() {
  const { businessId } = useCurrentBusiness();
  const [view, setView] = useState<View | null>(null);
  const [warehouse, setWarehouse] = useState<string>();
  const [tab, setTab] = useState<"orders" | "backorders" | "purchases">("orders");
  const [version, setVersion] = useState(0);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  const refresh = useCallback(() => { setChecking(true); setVersion((current) => current + 1); }, []);

  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.search).get("warehouse");
    if (fromLink) setWarehouse(fromLink);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => { window.removeEventListener("focus", refresh); window.removeEventListener("pageshow", refresh); };
  }, [refresh]);

  useEffect(() => {
    if (!businessId) return;
    let active = true;
    setChecking(true);
    setError("");
    getOrderWorkflowAction(warehouse).then((result) => {
      if (!active) return;
      setError(result.error ?? "");
      setView(result.data);
    }).catch(() => {
      if (active) { setView(null); setError("Orders could not be loaded. Refresh and try again."); }
    }).finally(() => {
      if (active) setChecking(false);
    });
    return () => { active = false; };
  }, [businessId, warehouse, version]);

  const warehouseId = view?.warehouseId;
  const orders = view?.orders.filter((order) => tab !== "backorders" || order.lines.some((line) => outstanding(line) > 0)) ?? [];
  const tabs = [["orders", "Fulfillment orders"], ["backorders", "Backorder queue"], ["purchases", "Purchase receiving"]] as const;

  return <div className="mx-auto grid w-full max-w-6xl gap-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Orders &amp; backorders</h1>
      <Button asChild variant="outline"><Link href="/inventory" prefetch={false}>Warehouse inventory</Link></Button>
    </div>
    {!businessId && <p>Select a business in the sidebar to view orders.</p>}
    {businessId && <div className="flex flex-wrap items-end gap-3">
      {view?.warehouses.length && !checking ? <Field label="Warehouse">
        <select className={selectStyle} value={warehouseId} onChange={(event) => { setChecking(true); setWarehouse(event.target.value); }}>
          {view.warehouses.map((item) => <option value={item.id} key={item.id}>{item.name} ({item.code})</option>)}
        </select>
      </Field> : null}
      <Button type="button" variant="outline" onClick={refresh}>Refresh</Button>
      {error && warehouse && <Button type="button" variant="outline" onClick={() => { setChecking(true); setWarehouse(undefined); }}>Choose an available warehouse</Button>}
    </div>}
    {businessId && checking && <p role="status" className="text-muted-foreground text-sm">Loading warehouse orders…</p>}
    {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
    {view && !warehouseId && <p>You have no warehouse grants. Ask a business administrator for access.</p>}
    {view && warehouseId && <div hidden={checking} key={warehouseId}>
      <nav aria-label="Order views" className="mb-5 flex flex-wrap gap-2">
        {tabs.map(([key, label]) => <Button key={key} type="button" aria-pressed={tab === key} variant={tab === key ? "default" : "outline"} onClick={() => setTab(key)}>{label}</Button>)}
      </nav>
      {tab === "purchases" ? <div className="grid gap-5">
        {view.canReceive && <NewOrder view={view} warehouseId={warehouseId} replenishment refresh={refresh} />}
        {view.purchases.length === 0 && <p className="text-muted-foreground">No replenishment orders in this warehouse.</p>}
        {view.purchases.map((order) => <PurchaseCard key={order.id} order={order} view={view} warehouseId={warehouseId} refresh={refresh} />)}
      </div> : <div className="grid gap-5">
        {tab === "orders" && view.canPack && <NewOrder view={view} warehouseId={warehouseId} replenishment={false} refresh={refresh} />}
        {tab === "backorders" && <ReviewAllocation view={view} warehouseId={warehouseId} refresh={refresh} />}
        {orders.length === 0 && <p className="text-muted-foreground">{tab === "backorders" ? "No backordered lines in this warehouse." : "No fulfillment orders in this warehouse."}</p>}
        {orders.map((order) => <OrderCard key={order.id} order={order} view={view} warehouseId={warehouseId} refresh={refresh} />)}
      </div>}
    </div>}
  </div>;
}
