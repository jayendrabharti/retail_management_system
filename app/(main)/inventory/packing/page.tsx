"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createWarehousePackageAction, findPackagesByTrackingAction, getPackingViewAction, updateWarehousePackageAction } from "@/actions/packing";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useWorkflowWrite } from "@/lib/use-workflow-write";
import { useCurrentBusiness } from "@/providers/BusinessProvider";
import { PackagePlanPanel } from "./package-plan-panel";

type View = NonNullable<Awaited<ReturnType<typeof getPackingViewAction>>["data"]>;
type Order = NonNullable<View["order"]>;
type Parcel = Order["packages"][number];
type PackageHistory = View["events"];
type Change = Parameters<typeof updateWarehousePackageAction>[0]["change"];
type Refresh = () => void;
const select = "border-input bg-background h-9 rounded-md border px-3 text-sm";
const read = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const dateText = (date: Date) => date.toISOString().slice(0, 10);
const today = () => {
  const now = new Date();
  return dateText(new Date(now.getTime() - now.getTimezoneOffset() * 60_000));
};
const labels = {
  quantities: "Edit draft quantities",
  pack: "Mark packed", unpack: "Unpack", cancel: "Cancel package",
  ship: "Ship package", deliver: "Record delivery", "correct-delivery": "Correct delivery", issue: "Record shipment issue",
} satisfies Record<Change, string>;
const changes: Record<Parcel["status"], Change[]> = {
  DRAFT: ["quantities", "pack", "cancel"], PACKED: ["ship", "unpack", "cancel"],
  SHIPPED: ["deliver", "correct-delivery", "issue"], DELIVERED: ["correct-delivery", "issue"], CANCELLED: [],
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1 text-sm font-medium">{label}{children}</label>;
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="grid gap-3">{children}</CardContent></Card>;
}

function NewPackage({ order, warehouseId, refresh }: { order: Order; warehouseId: string; refresh: Refresh }) {
  const { pending, run } = useWorkflowWrite(refresh);
  const available = order.lines.filter((line) => line.allocated > line.claimed);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const lines = available.map((line) => ({ lineId: line.id, quantity: Number(read(values, line.id)) })).filter((line) => line.quantity > 0);
    void run({ warehouseId, orderId: order.id, lines }, createWarehousePackageAction, "Package draft created", () => form.reset());
  }
  return <Panel title="New package">
    {available.length === 0 ? <p className="text-muted-foreground text-sm">No unclaimed allocated units are available to pack.</p>
      : <form onSubmit={submit} className="grid gap-3">
        <p className="text-muted-foreground text-sm">Mark the draft packed when the items are ready. That claims its allocation and issues the slip.</p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {available.map((line) => <Field key={line.id} label={`${line.product.name} · ${line.product.sku}`}>
            <Input name={line.id} type="number" min={0} max={line.allocated - line.claimed} step={1} placeholder="0" />
            <span className="text-muted-foreground font-normal">{line.allocated - line.claimed} available to pack</span>
          </Field>)}
        </div>
        <Button disabled={pending} className="justify-self-start">Create draft package</Button>
      </form>}
  </Panel>;
}

function PackageUpdate({ parcel, order, warehouseId, refresh, history, corrected }: {
  parcel: Parcel; order: Order; warehouseId: string; refresh: Refresh; history: PackageHistory; corrected: Set<string>;
}) {
  const deliveries = history.flatMap(({ change, operationId, createdAt }) => change?.change === "deliver" && !corrected.has(operationId)
    ? [{ ...change, operationId, createdAt }] : []);
  const options = changes[parcel.status].filter((option) => option !== "correct-delivery" || deliveries.length > 0);
  const [change, setChange] = useState<Change | "">("");
  const [correctTracking, setCorrectTracking] = useState(false);
  const { pending, run } = useWorkflowWrite(refresh);
  const outstanding = parcel.items.filter((item) => item.delivered < item.quantity);
  if (!options.length) return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!change || !options.includes(change)) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const base = { warehouseId, packageId: parcel.id };
    const tracking = { carrier: read(values, "carrier"), tracking: read(values, "tracking") };
    const payload = change === "quantities" ? { ...base, change, expectedRevision: parcel.contentsRevision,
      lines: parcel.items.map((item) => ({ lineId: item.lineId, quantity: Number(read(values, item.lineId)) })) }
      : change === "ship" ? { ...base, change, ...tracking, shippedOn: read(values, "shippedOn") }
      : change === "deliver" ? { ...base, change, deliveredOn: read(values, "deliveredOn"), lines: outstanding.map((item) => ({
        lineId: item.lineId, quantity: Number(read(values, item.lineId)),
      })).filter((item) => item.quantity > 0) }
      : change === "correct-delivery" ? { ...base, change, deliveryOperationId: read(values, "deliveryOperationId"), reason: read(values, "reason") }
      : change === "cancel" ? { ...base, change, reason: read(values, "reason") }
      : change === "issue" ? { ...base, change, reason: read(values, "reason"), correction: correctTracking ? tracking : undefined }
      : { ...base, change };
    const success = { quantities: "Package quantities saved", pack: "Package packed", unpack: "Package unpacked", cancel: "Package cancelled",
      ship: "Package shipped", deliver: "Delivery recorded", "correct-delivery": "Delivery corrected", issue: "Shipment issue recorded" }[change];
    void run(payload, updateWarehousePackageAction, success, () => { form.reset(); setChange(""); setCorrectTracking(false); });
  }

  return <form onSubmit={submit} className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
    <Field label="Package action"><select className={select} value={change} onChange={(event) => {
      setChange(event.target.value as Change | ""); setCorrectTracking(false);
    }}>
      <option value="">Select an action</option>
      {options.map((option) => <option key={option} value={option}>{labels[option]}</option>)}
    </select></Field>
    {change === "quantities" && parcel.items.map((item) => <Field key={item.lineId}
      label={`Package quantity · ${order.lines.find((line) => line.id === item.lineId)?.product.name}`}>
      <Input name={item.lineId} type="number" min={1} max={1000000} step={1} defaultValue={item.quantity} required />
    </Field>)}
    {change === "ship" && <Field label="Shipping date"><Input name="shippedOn" type="date" defaultValue={today()} required /></Field>}
    {change === "issue" && <label className="flex items-center gap-2 self-end text-sm">
      <input type="checkbox" checked={correctTracking} onChange={(event) => setCorrectTracking(event.target.checked)} /> Correct carrier and tracking
    </label>}
    {(change === "ship" || (change === "issue" && correctTracking)) && <>
      <Field label="Carrier"><Input name="carrier" maxLength={80} defaultValue={parcel.shipment?.carrier} required /></Field>
      <Field label="Tracking number"><Input name="tracking" maxLength={120} defaultValue={parcel.shipment?.tracking} required /></Field>
    </>}
    {change === "deliver" && <>
      <Field label="Delivery date"><Input name="deliveredOn" type="date" min={parcel.shipment && dateText(parcel.shipment.shippedOn) || undefined} defaultValue={today()} required /></Field>
      {outstanding.map((item) => <Field key={item.lineId} label={`Delivered quantity · ${order.lines.find((line) => line.id === item.lineId)?.product.name}`}>
        <Input name={item.lineId} type="number" min={0} max={item.quantity - item.delivered} step={1} placeholder="0" />
      </Field>)}
    </>}
    {change === "correct-delivery" && <>
      <Field label="Delivery entry"><select className={select} name="deliveryOperationId" required>
        <option value="">Select a delivery</option>
        {deliveries.map((delivery) => <option key={delivery.operationId} value={delivery.operationId}>
          {delivery.deliveredOn} · {delivery.lines.map((item) => `${item.quantity} × ${order.lines.find((line) => line.id === item.lineId)?.product.name}`).join(", ")}
          {` (recorded ${delivery.createdAt.toLocaleString()})`}
        </option>)}
      </select></Field>
      <p className="text-muted-foreground self-end text-sm">This reverses the entire delivery entry. You can then record the correct quantities.</p>
    </>}
    {(change === "cancel" || change === "issue" || change === "correct-delivery") && <Field label="Reason"><Input name="reason" minLength={3} maxLength={300} required /></Field>}
    {(change === "cancel" || change === "unpack") && <p className="text-muted-foreground self-end text-sm">The order reservation stays available for repacking.</p>}
    {change === "issue" && <p className="text-muted-foreground self-end text-sm">This records the issue in shipment history. Stock and payment balances stay as posted.</p>}
    <Button type="submit" size="sm" disabled={pending || !change || !options.includes(change)} className="self-end justify-self-start">
      {change ? labels[change] : "Apply action"}
    </Button>
  </form>;
}

function PackageCard({ parcel, order, view, warehouseId, refresh }: { parcel: Parcel; order: Order; view: View; warehouseId: string; refresh: Refresh }) {
  const delivered = parcel.items.reduce((sum, item) => sum + item.delivered, 0);
  const quantity = parcel.items.reduce((sum, item) => sum + item.quantity, 0);
  const status = parcel.status.toLowerCase();
  const history = view.events.filter((event) => event.entityId === parcel.id);
  const corrected = new Set(history.flatMap(({ change }) => change?.change === "correct-delivery" ? [change.deliveryOperationId] : []));
  return <section id={`package-${parcel.id}`} aria-label={`Package #${parcel.number}`} className="scroll-mt-4" tabIndex={-1}>
    <Panel title={`Package #${parcel.number}`}>
      <p className="text-sm"><span className="font-medium capitalize">{status}</span>{parcel.status === "SHIPPED" && delivered > 0 && " · Partial delivery"}
        {" · "}{quantity} units{parcel.shipment && ` · Delivered ${delivered} of ${quantity}`}</p>
      <ul className="grid gap-1 text-sm" aria-label="Package contents">
        {parcel.items.map((item) => {
          const product = order.lines.find((line) => line.id === item.lineId)?.product;
          return <li key={item.lineId}>{product?.name} · {product?.sku} · Quantity {item.quantity}{parcel.shipment && ` · Delivered ${item.delivered}`}</li>;
        })}
      </ul>
      {parcel.shipment && <p className="text-sm">{parcel.shipment.carrier} · Tracking {parcel.shipment.tracking} · Shipped {dateText(parcel.shipment.shippedOn)}
        {parcel.shipment.lastDeliveryOn && ` · Latest delivery ${dateText(parcel.shipment.lastDeliveryOn)}`}</p>}
      {view.canPack && parcel.status === "DRAFT" && <Button asChild size="sm" variant="outline" className="justify-self-start">
        <a href={`/inventory/packing/${encodeURIComponent(parcel.id)}/slip/preview`} target="_blank" rel="noopener noreferrer">Preview packing slip</a>
      </Button>}
      {parcel.slips && parcel.slips.length > 0 && <div className="flex flex-wrap gap-2">
        {parcel.slips.map(({ revision }) => <Button key={revision} asChild size="sm" variant="outline">
          <a href={`/inventory/packing/${encodeURIComponent(parcel.id)}/slip/${revision}`} target="_blank" rel="noopener noreferrer">
            {revision === parcel.slipRevision && parcel.status !== "DRAFT" && parcel.status !== "CANCELLED" ? "Print packing slip" : "Open previous slip"} #{revision}
          </a>
        </Button>)}
      </div>}
      {view.canPack && <PackageUpdate key={parcel.status} parcel={parcel} order={order}
        warehouseId={warehouseId} refresh={refresh} history={history} corrected={corrected} />}
      <PackagePlanPanel key={parcel.contentsRevision + ":" + parcel.status} warehouseId={warehouseId} packageId={parcel.id}
        canPlan={view.canPack && parcel.status === "DRAFT"} />
      {history.length > 0 && <details className="text-sm"><summary className="cursor-pointer font-medium">Package history</summary>
        <ul className="mt-1 space-y-1">{history.map(({ operationId, createdAt, change }) => <li key={operationId}>
          {createdAt.toLocaleString()} · {change ? labels[change.change] : "Draft created"}
          {change?.change === "ship" && ` · ${change.shippedOn} · ${change.carrier} · ${change.tracking}`}
          {change?.change === "deliver" && ` · ${change.deliveredOn} · ${change.lines.reduce((sum, row) => sum + row.quantity, 0)} units`}
          {corrected.has(operationId) && " · Corrected"}
          {change && "reason" in change && ` · ${change.reason}`}
          {change?.change === "issue" && change.correction && ` · ${change.correction.carrier} · ${change.correction.tracking}`}
        </li>)}</ul>
      </details>}
    </Panel>
  </section>;
}

function TrackingLookup({ warehouseId }: { warehouseId: string }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof findPackagesByTrackingAction>>>();
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const tracking = read(new FormData(event.currentTarget), "tracking");
    setResult(undefined);
    setPending(true);
    try {
      setResult(await findPackagesByTrackingAction({ warehouseId, tracking }));
    } catch {
      setResult({ data: null, error: "Tracking results could not be loaded. Try again." });
    } finally {
      setPending(false);
    }
  }

  return <Panel title="Find a shipment">
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <Field label="Exact tracking number"><Input name="tracking" maxLength={120} required /></Field>
      <Button disabled={pending} variant="outline">Find shipment</Button>
    </form>
    {pending && <p role="status" className="text-muted-foreground text-sm">Looking up shipments…</p>}
    {result?.error && <p role="alert" className="text-destructive text-sm">{result.error}</p>}
    {result?.data && (result.data.packages.length === 0
      ? <p role="status" className="text-muted-foreground text-sm">No shipment with that tracking number in this warehouse.</p>
      : <ul className="space-y-1 text-sm">{result.data.packages.map((parcel) => {
        const params = new URLSearchParams({ warehouse: warehouseId, order: parcel.order.id, package: parcel.id });
        return <li key={parcel.id}>
          <a className="font-medium underline" href={`/inventory/packing?${params}`}>Open package #{parcel.number}</a>
          {` · Order #${parcel.order.number} · ${parcel.shipment?.carrier} · `}<span className="capitalize">{parcel.status.toLowerCase()}</span>
        </li>;
      })}</ul>)}
    {result?.data?.more && <p role="status" className="text-muted-foreground text-sm">Showing the latest 50 matching packages.</p>}
  </Panel>;
}

export default function PackingPage() {
  const { businessId } = useCurrentBusiness();
  return <Packing key={businessId ?? "no-business"} businessId={businessId ?? undefined} />;
}

function Packing({ businessId }: { businessId?: string }) {
  const [selection, setSelection] = useState<{ warehouseId?: string; orderId?: string; packageId?: string }>();
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const focusedPackage = useRef<string | undefined>(undefined);
  const refresh = useCallback(() => { setLoading(true); setVersion((value) => value + 1); }, []);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setSelection({ warehouseId: params.get("warehouse") || undefined, orderId: params.get("order") || undefined,
      packageId: params.get("package") || undefined });
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => { window.removeEventListener("focus", refresh); window.removeEventListener("pageshow", refresh); };
  }, [refresh]);
  useEffect(() => {
    if (!businessId || !selection) return;
    let active = true;
    setLoading(true);
    getPackingViewAction(selection).then((result) => {
      if (active) { setError(result.error ?? ""); setView(result.data); }
    }).catch(() => {
      if (active) { setView(null); setError("Packing data could not be loaded. Refresh and try again."); }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [businessId, selection, version]);
  const selectedPackageId = selection?.packageId;
  const packageVisible = !!view?.order?.packages.some((parcel) => parcel.id === selectedPackageId);
  useEffect(() => {
    if (loading || !selectedPackageId || !packageVisible || focusedPackage.current === selectedPackageId) return;
    const detail = document.getElementById(`package-${selectedPackageId}`);
    if (detail) {
      detail.scrollIntoView({ block: "start" });
      detail.focus({ preventScroll: true });
      focusedPackage.current = selectedPackageId;
    }
  }, [loading, packageVisible, selectedPackageId]);
  const warehouseId = selection?.warehouseId;
  return <main className="mx-auto grid w-full max-w-6xl gap-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Packing &amp; shipments</h1>
      <div className="flex flex-wrap gap-2">
        {view?.canManageTemplates && <Button asChild variant="outline"><Link href="/bills/documents?kind=PACKING_SLIP">Slip templates</Link></Button>}
        {view?.canManageTemplates && <Button asChild variant="outline"><Link href="/inventory/packing/setup">Packing setup</Link></Button>}
        <Button asChild variant="outline"><Link href="/inventory/orders" prefetch={false}>Orders &amp; backorders</Link></Button>
      </div>
    </div>
    {!businessId && <p>Select a business in the sidebar.</p>}
    {businessId && <div className="flex flex-wrap items-end gap-3">
      {!!view?.warehouses.length && <Field label="Packing warehouse"><select className={select} disabled={loading} value={warehouseId ?? ""}
        onChange={(event) => { setLoading(true); setSelection({ warehouseId: event.target.value || undefined }); }}>
        <option value="">Select a warehouse</option>
        {view.warehouses.map((row) => <option key={row.id} value={row.id}>{row.name} ({row.code})</option>)}
      </select></Field>}
      {!!view?.orders.length && <Field label="Fulfillment order"><select className={select} disabled={loading} value={selection?.orderId ?? ""}
        onChange={(event) => { setLoading(true); setSelection({ warehouseId, orderId: event.target.value || undefined }); }}>
        <option value="">Select an order</option>
        {view.orders.map((row) => <option key={row.id} value={row.id}>Fulfillment order #{row.number}</option>)}
      </select></Field>}
      <Button variant="outline" onClick={refresh}>Refresh</Button>
      {error && warehouseId && <Button variant="outline" onClick={() => setSelection({})}>Choose another warehouse</Button>}
    </div>}
    {businessId && loading && <p role="status" className="text-muted-foreground">Loading packing…</p>}
    {businessId && error && <p role="alert" className="text-destructive">{error}</p>}
    {warehouseId && view?.warehouses.some((row) => row.id === warehouseId) && <TrackingLookup key={warehouseId} warehouseId={warehouseId} />}
    {view && !loading && !view.order && <p className="text-muted-foreground">{!view.warehouses.length ? "You have no warehouse grants."
      : !warehouseId ? "Choose a warehouse to view fulfillment orders." : view.orders.length ? "Choose a fulfillment order." : "This warehouse has no fulfillment orders."}</p>}
    {view?.order && warehouseId && <div hidden={loading} key={view.order.id} className="space-y-4">
      <Panel title={`Fulfillment order #${view.order.number}`}>
        <ul className="grid gap-1 text-sm">
          {view.order.lines.map((line) => <li key={line.id}>{line.product.name} · Allocated {line.allocated} · Packed {line.claimed} · Available to pack {line.allocated - line.claimed}</li>)}
        </ul>
      </Panel>
      {view.canPack ? <NewPackage order={view.order} warehouseId={warehouseId} refresh={refresh} />
        : <p className="text-muted-foreground text-sm">This warehouse requires the Pack grant to change packages or open slips.</p>}
      {view.order.packages.length === 0 && <p className="text-muted-foreground">No packages have been created for this order.</p>}
      {view.order.packages.map((parcel) => <PackageCard key={parcel.id} parcel={parcel} order={view.order!} view={view} warehouseId={warehouseId} refresh={refresh} />)}
    </div>}
  </main>;
}
