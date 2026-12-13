"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  getChannelSettingsAction, saveChannelAction, setChannelPausedAction, saveChannelMappingAction, previewChannelAction,
  submitChannelEventAction, changeChannelInboxAction, getChannelInboxSourceAction, reconcileChannelAction, retryChannelPublicationAction,
} from "@/actions/channels";
import { documentSourceUrl } from "@/lib/document-layout";
import { createShopifyChannelAction, fetchShopifyOrderAction, getShopifyCatalogAction, setShopifyWritesAction, shopifyPollAction } from "@/actions/shopify";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

type View = NonNullable<Awaited<ReturnType<typeof getChannelSettingsAction>>["data"]>;
type Channel = View["channels"][number];
type Detail = NonNullable<View["detail"]>;
type Scope = { businessId: string; channelId: string };
type Notice = { text: string; error?: boolean };
type Filter = "ALL" | "OPEN" | "CANCEL_PENDING" | "CANCELLED";
const selectClass = "w-full rounded-md border border-input bg-background p-2 text-sm";
const date = (value?: Date | null) => value ? new Date(value).toLocaleString() : "Not yet";
const read = (form: FormData, name: string) => String(form.get(name) ?? "");
const labels: Record<string, string> = {
  OPEN: "Open", CANCEL_PENDING: "Cancellation needs attention", CANCELLED: "Cancelled",
  PENDING: "Queued", APPLIED: "Applied", IGNORED: "Ignored", EXCEPTION: "Needs attention", DISCARDED: "Discarded",
  READY: "Queued", RUNNING: "Processing", SUCCEEDED: "Processed", FAILED: "Failed",
  FIXTURE_EXPORT_READY: "Fixture export ready", SUPERSEDED: "Superseded by newer stock", ACCESS: "Operator authorization required",
  SHOPIFY_STOCK_CURRENT: "Shopify stock already current", SHOPIFY_STOCK_PUBLISHED: "Stock published to Shopify",
  SHOPIFY_SHIPMENT_CURRENT: "Shopify fulfillment already current", SHOPIFY_SHIPMENT_PUBLISHED: "Fulfillment created in Shopify",
  SHOPIFY_TRACKING_UPDATED: "Shopify tracking updated", SHOPIFY_INBOX_BEHIND: "Complete the Shopify poll and resolve outstanding inbox exceptions",
  SHOPIFY_SHIPMENT_REVIEW: "Check Shopify for a matching fulfillment before retrying",
  SHOPIFY_WRITES_DISABLED: "Enable this write type before retrying", SHOPIFY_POLL: "Poll failed. Verify the connection and retry",
  RATE_LIMITED: "Shopify rate limit. Waiting before retry", INVALID_CREDENTIAL: "Reconnect the Shopify development store",
  SHOPIFY_INVENTORY_MAPPING: "Activate tracked inventory for this variant at the mapped Shopify location",
  SHOPIFY_FULFILLMENT_MAPPING: "Check the assigned Shopify fulfillment location and remaining units",
  SHOPIFY_INVENTORY_REJECTED: "Shopify rejected the inventory change", SHOPIFY_SHIPMENT_REJECTED: "Shopify rejected the fulfillment or tracking change",
  SHOPIFY_RESPONSE: "Shopify returned an unexpected response. Check store access and the source record.",
  SHOPIFY_VERSION: "Shopify returned a different version of the Admin API",
  SCOPE_MISMATCH: "Review the Shopify app’s installed scopes in Connections",
  NOT_CONFIGURED: "Configure the Shopify development-store credentials and business binding",
  RECONNECT: "Reconnect the Shopify store in Settings", SHOPIFY_DEV_STORE: "The Shopify account must be a development store",
};

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="grid gap-3">{children}</CardContent></Card>;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1 text-sm">{label}{children}</label>;
}
function Feedback({ notice }: { notice?: Notice }) {
  return notice ? <p className={notice.error ? "text-sm text-destructive" : "text-sm"} role={notice.error ? "alert" : "status"}>{notice.text}</p> : null;
}

function useRequest() {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  async function run<T>(call: () => Promise<{ data: T | null; error: string | null }>, done: (data: T) => string | Notice) {
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await call();
      if (result.data === null) { setNotice({ text: result.error ?? "The request could not be completed.", error: true }); return; }
      const feedback = done(result.data);
      setNotice(typeof feedback === "string" ? { text: feedback } : feedback);
    } catch { setNotice({ text: "The request could not be completed.", error: true }); }
    finally { setBusy(false); }
  }
  return { busy, notice, run, setNotice };
}

function ChannelForm({ view, businessId, row, saved }: { view: View; businessId: string; row?: Channel; saved: (id: string) => void }) {
  const { busy, notice, run } = useRequest();
  const request = useRef<string>(undefined);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    request.current ??= crypto.randomUUID();
    void run(() => saveChannelAction({ businessId, channelId: row?.id, requestId: request.current!,
      name: read(data, "name"), key: row?.key ?? read(data, "key"), customerId: read(data, "customer"),
    }), (result) => {
      request.current = undefined;
      if (!row) form.reset();
      saved(result.id);
      return row ? "Channel settings saved." : "Fixture channel created.";
    });
  }
  return <form onSubmit={submit} className="grid gap-2">
    <div className="grid gap-2 sm:grid-cols-3">
      <Field label="Channel name"><Input name="name" required maxLength={80} defaultValue={row?.name} /></Field>
      <Field label="Channel key"><Input name="key" required pattern="[a-z0-9][a-z0-9\-]{1,49}" defaultValue={row?.key} disabled={!!row} /></Field>
      <Field label="Customer account"><select name="customer" className={selectClass} defaultValue={row?.customerId ?? ""} required>
        <option value="">Select customer</option>
        {view.customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
      </select></Field>
    </div>
    {!view.customers.length && <p className="text-sm">Add an active customer in Parties to use as this channel’s billing account.</p>}
    <div><Button type="submit" disabled={busy || !view.customers.length}>{row ? "Save channel" : "Create fixture channel"}</Button></div>
    <Feedback notice={notice} />
  </form>;
}

function MappingForms({ scope, view, detail, refresh }: { scope: Scope; view: View; detail: Detail; refresh: () => void }) {
  const { busy, notice, run } = useRequest();
  function save(type: "SKU" | "LOCATION" | "STATUS", event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const request = type === "SKU"
      ? { ...scope, type, externalSku: read(data, "sku"), productId: read(data, "product") } as const
      : type === "LOCATION"
        ? { ...scope, type, externalLocationId: read(data, "location"), warehouseId: read(data, "warehouse"),
          buffer: Number(read(data, "buffer")), quota: read(data, "quota") ? Number(read(data, "quota")) : null } as const
        : { ...scope, type, sourceStatus: read(data, "sourceStatus"),
          status: read(data, "status") === "CANCELLED" ? "CANCELLED" : "CONFIRMED" } as const;
    void run(() => saveChannelMappingAction(request), () => { form.reset(); refresh(); return "Mapping saved."; });
  }
  return <Panel title="Mappings">
    <div className="grid gap-4 lg:grid-cols-3">
      <form className="grid content-start gap-2" onSubmit={(event) => save("SKU", event)}>
        <Field label={detail.shopifySync ? "Shopify variant ID" : "External SKU"}><Input name="sku" required /></Field>
        <Field label="Local product"><select className={selectClass} name="product" required>
          <option value="">Select tracked product</option>
          {view.products.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.sku})</option>)}
        </select></Field>
        <Button type="submit" disabled={busy}>Save SKU mapping</Button>
        <ul className="grid gap-1 text-sm">{detail.skus.map((item) => <li key={item.externalSku}>
          {item.externalSku} → {view.products.find((product) => product.id === item.productId)?.name ?? "Inactive product"}
        </li>)}</ul>
      </form>
      <form className="grid content-start gap-2" onSubmit={(event) => save("LOCATION", event)}>
        <Field label={detail.shopifySync ? "Shopify location ID" : "External location"}><Input name="location" required /></Field>
        <Field label="Local warehouse"><select className={selectClass} name="warehouse" required>
          <option value="">Select warehouse</option>
          {view.warehouses.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.code})</option>)}
        </select></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Buffer"><Input name="buffer" type="number" min="0" max="1000000" step="1" defaultValue="0" required /></Field>
          <Field label="Quota"><Input name="quota" type="number" min="0" max="1000000" step="1" placeholder="Uncapped" /></Field>
        </div>
        <Button type="submit" disabled={busy}>Save location mapping</Button>
        <ul className="grid gap-1 text-sm">{detail.locations.map((item) => <li key={item.externalLocationId}>
          {item.externalLocationId} → {view.warehouses.find((warehouse) => warehouse.id === item.warehouseId)?.name}
          { ` · buffer ${item.buffer} · quota ${item.quota ?? "uncapped"}`}
        </li>)}</ul>
      </form>
      {!detail.shopifySync && <form className="grid content-start gap-2" onSubmit={(event) => save("STATUS", event)}>
        <Field label="Source status"><Input name="sourceStatus" required /></Field>
        <Field label="SEED status"><select name="status" className={selectClass}>
          <option value="CONFIRMED">Confirmed</option><option value="CANCELLED">Cancelled</option>
        </select></Field>
        <Button type="submit" disabled={busy}>Save status mapping</Button>
        <p className="text-sm text-muted-foreground">CONFIRMED and CANCELLED are built in. SEED records shipments through its warehouse workflow.</p>
        <ul className="grid gap-1 text-sm">{Object.entries(detail.statusAliases ?? {}).map(([from, to]) => <li key={from}>{from} → {String(to)}</li>)}</ul>
      </form>}
    </div>
    <Feedback notice={notice} />
  </Panel>;
}

function ImportForm({ scope, detail, currency, refresh }: { scope: Scope; detail: Detail; currency: string; refresh: () => void }) {
  const [json, setJson] = useState("");
  const { busy, notice, run } = useRequest();
  function sample() {
    const id = crypto.randomUUID();
    setJson(JSON.stringify({
      version: 1, eventId: "sample-event-" + id, orderId: "sample-order-" + id, revision: 1, status: "CONFIRMED",
      order: {
        locationId: detail.locations[0]?.externalLocationId ?? "ONLINE", currency,
        orderedAt: new Date().toISOString(), shippingAmount: "10.00", declaredTotal: "199.00",
        shipping: { name: "Fixture recipient", line1: "1 Sample Lane", city: "Fixture City", postalCode: "000000", country: "India" },
        lines: [{ lineId: "line-1", sku: detail.skus[0]?.externalSku ?? "FIXTURE-001",
          quantity: 2, unitPrice: "100.00", taxRate: "5", discountRate: "10" }],
      },
    }, null, 2));
  }
  return <Panel title="Import fixture event">
    <p className="text-sm text-muted-foreground">Paste a version 1 JSON event. Preview checks the mappings and total. Submitting saves the event in the inbox even when a mapping needs attention.</p>
    <Field label="Event JSON"><Textarea value={json} onChange={(event) => setJson(event.target.value)} rows={10} maxLength={48000} className="font-mono text-xs" /></Field>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" onClick={sample} disabled={busy}>Use sample order</Button>
      <Button type="button" variant="outline" disabled={busy || !json.trim()} onClick={() => run(
        () => previewChannelAction({ ...scope, json }), (data) => data.ignored ? "Preview · An earlier revision would be ignored."
          : data.status === "CANCELLED" ? "Preview · Cancellation of eligible units."
          : `Preview · ${data.lines.map((line) => `${line.quantity} × ${line.productName}`).join(", ")} · ${currency} ${data.total}.`,
      )}>Preview import</Button>
      <Button type="button" disabled={busy || !json.trim()} onClick={() => run(
        () => submitChannelEventAction({ ...scope, json }), (data) => {
          refresh();
          return { text: data.message ?? "Event saved in the inbox.", error: data.status === "EXCEPTION" };
        },
      )}>Submit fixture event</Button>
    </div>
    <Feedback notice={notice} />
  </Panel>;
}

function Inbox({ scope, detail, refresh }: { scope: Scope; detail: Detail; refresh: () => void }) {
  const [onlyExceptions, setOnlyExceptions] = useState(false);
  const [source, setSource] = useState<{ id: string; value: string }>();
  const { busy, notice, run } = useRequest();
  const rows = detail.inbox.filter((row) => !onlyExceptions || row.status === "EXCEPTION");
  return <Panel title="Inbound inbox">
    <label className="text-sm"><input type="checkbox" checked={onlyExceptions} onChange={(event) => setOnlyExceptions(event.target.checked)} /> Exceptions only</label>
    <Feedback notice={notice} />
    {!rows.length && <p className="text-sm text-muted-foreground">{onlyExceptions ? "No exceptions in recent events." : "No inbound events yet."}</p>}
    {rows.map((row) => <div key={row.id} className="grid gap-1 rounded-md border p-3 text-sm">
      <strong className="break-all">{row.externalOrderId} · {labels[row.status]}</strong>
      <p className="break-all text-muted-foreground">Event {row.externalEventId} · revision {row.revision} · {row.attempts} attempts · {date(row.processedAt ?? row.receivedAt)}</p>
      {row.message && <p>{row.message}</p>}
      <div><Button variant="outline" size="sm" disabled={busy} onClick={() => {
        if (source?.id === row.id) { setSource(undefined); return; }
        void run(() => getChannelInboxSourceAction({ ...scope, id: row.id }), (result) => {
          setSource({ id: row.id, value: result.json });
          return "Source event loaded.";
        });
      }}>{source?.id === row.id ? "Hide source" : "View source"}</Button></div>
      {source?.id === row.id && <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 text-xs">{source.value}</pre>}
      {(row.status === "EXCEPTION" || row.status === "PENDING") && <div className="mt-1 flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => run(
          () => changeChannelInboxAction({ ...scope, id: row.id, action: "RETRY" }),
          (result) => { refresh(); return { text: result.message ?? "Event is queued.", error: result.status === "EXCEPTION" }; },
        )}>Retry event</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => {
          if (window.confirm("Discard this inbound event? The inbox record will be retained.")) void run(
            () => changeChannelInboxAction({ ...scope, id: row.id, action: "DISCARD" }),
            () => { refresh(); return "Event discarded."; },
          );
        }}>Discard event</Button>
      </div>}
    </div>)}
  </Panel>;
}

function Orders({ detail, filter }: { detail: Detail; filter: (state: Filter, query: string) => void }) {
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    filter(read(fields, "state") as Filter, read(fields, "query"));
  }
  return <Panel title="Channel orders">
    <form className="flex flex-wrap items-end gap-2" onSubmit={search}>
      <Field label="Order reference"><Input name="query" placeholder="External order ID" maxLength={100} /></Field>
      <Field label="Order state"><select name="state" className={selectClass}>
        <option value="ALL">All states</option><option value="OPEN">Open</option><option value="CANCEL_PENDING">Cancellation needs attention</option>
        <option value="CANCELLED">Cancelled</option>
      </select></Field>
      <Button type="submit" variant="outline">Filter orders</Button>
    </form>
    {!detail.orders.length && <p className="text-sm text-muted-foreground">No channel orders match.</p>}
    {detail.orders.map((row) => {
      const units = row.order?.lines.reduce((sum, line) => ({
        ordered: sum.ordered + line.ordered, fulfilled: sum.fulfilled + line.fulfilled,
        allocated: sum.allocated + line.allocated, cancelled: sum.cancelled + line.cancelled,
      }), { ordered: 0, fulfilled: 0, allocated: 0, cancelled: 0 });
      return <div key={row.id} className="grid gap-1 rounded-md border p-3 text-sm">
        <strong className="break-all">{row.externalOrderId} · {labels[row.state]}</strong>
        <p>Source {row.sourceStatus} · revision {row.lastRevision}</p>
        {units && <p>Fulfillment · {units.allocated} allocated · {units.ordered - units.cancelled - units.fulfilled - units.allocated} backordered · {units.fulfilled} dispatched · {units.cancelled} cancelled</p>}
        {!!row.order?.packages.length && <p>Packages · {row.order.packages.map((item) => item.status).join(", ")}</p>}
        {row.sale && <p>Sale #{row.sale.saleNumber} · {row.currency} {row.sale.totalAmount} · Payment {row.sale.payment}</p>}
        {row.sale?.warehouseId && row.order && <div className="flex flex-wrap gap-3">
          <Link className="underline" href={`/inventory/packing?${new URLSearchParams({ warehouse: row.sale.warehouseId, order: row.order.id })}`}>Packing &amp; shipments</Link>
          <Link className="underline" href={documentSourceUrl("SALES_ORDER", row.sale.warehouseId, "SALE", row.sale.id)}>Sales order document</Link>
        </div>}
      </div>;
    })}
  </Panel>;
}

function Publications({ scope, detail, paused, refresh }: { scope: Scope; detail: Detail; paused: boolean; refresh: () => void }) {
  const { busy, notice, run } = useRequest();
  return <Panel title="Inventory and shipment exports">
    <p className="text-sm">Last stock reconciliation {date(detail.reconciledAt)}</p>
    {detail.reconciliationError && <p role="alert" className="text-sm text-destructive">{detail.reconciliationError}</p>}
    <p className="text-sm text-muted-foreground">Stock comes from local warehouse availability after reservations, then buffer and quota. Processed fixture jobs produce JSON downloads.</p>
    <div><Button variant="outline" disabled={busy || paused} onClick={() => run(
      () => reconcileChannelAction(scope), (result) => { refresh(); return `${result.queued} stock updates queued.`; },
    )}>Reconcile stock now</Button></div>
    <Feedback notice={notice} />
    {!detail.stock.length && <p className="text-sm">Map a location and SKU, then reconcile to see publishable quantities.</p>}
    {!!detail.stock.length && <details><summary className="cursor-pointer text-sm">Publishable stock ({detail.stock.length})</summary>
      <ul className="mt-2 grid gap-1 text-sm">{detail.stock.map((item) => <li key={item.id}>
        {item.externalSku} · {item.externalLocationId} · {item.quantity} available · version {item.version}
      </li>)}</ul></details>}
    {!detail.outbound.length && <p className="text-sm text-muted-foreground">No inventory or shipment updates yet.</p>}
    {detail.outbound.map((job) => {
      const packet = job.event.payload as { sku?: string; externalOrderId?: string; locationId?: string; quantity?: number } | null;
      return <div key={job.id} className="grid gap-1 rounded-md border p-3 text-sm">
        <strong className="break-all">{job.kind === "CHANNEL_INVENTORY" ? "Stock" : "Shipment"} · {packet?.sku ?? packet?.externalOrderId}
          {typeof packet?.quantity === "number" && ` · ${packet.quantity} units`} · {labels[job.status]}</strong>
        <p>{packet?.locationId} · {job.resultCode ? labels[job.resultCode] ?? job.resultCode : "Waiting for worker"} · {job.attemptsUsed} attempts</p>
        <p className="text-muted-foreground">{job.status === "READY" ? `Next run ${date(job.nextRunAt)}`
          : `Last attempt ${date(job.attempts[0]?.finishedAt)}`}</p>
        <div>
          {!paused && job.resultCode === "FIXTURE_EXPORT_READY" && <a className="underline" href={`/bills/channels/${scope.channelId}/exports/${job.id}`}>Download fixture JSON</a>}
          {job.status === "FAILED" && <Button variant="outline" size="sm" disabled={busy} onClick={() => run(
            () => retryChannelPublicationAction({ ...scope, jobId: job.id, cycle: job.cycle }),
            (result) => { refresh(); return result.queued ? "Publication retry queued." : "This update was already queued."; },
          )}>Retry publication</Button>}
        </div>
      </div>;
    })}
  </Panel>;
}

function NewShopifyChannel({ view, businessId, saved }: { view: View; businessId: string; saved: (id: string) => void }) {
  const { busy, notice, run } = useRequest();
  const requestId = useRef<string>(undefined);
  const stores = view.shopifyConnections.filter((store) => !view.channels.some((row) => row.connectionId === store.id));
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    requestId.current ??= crypto.randomUUID();
    void run(() => createShopifyChannelAction({ businessId, requestId: requestId.current!, connectionId: read(fields, "connection"),
      name: read(fields, "name"), key: read(fields, "key"), customerId: read(fields, "customer"),
    }), (row) => { saved(row.id); requestId.current = undefined; return "Shopify channel created and paused for mapping."; });
  }
  return <Panel title="Shopify development store">
    {!stores.length ? <p className="text-sm"><Link href="/settings/connections" className="underline">Connect a Shopify development store</Link> to create a channel.</p> :
      <form onSubmit={submit} className="grid gap-3">
        <Field label="Shopify connection"><select name="connection" className={selectClass} required>
          <option value="">Choose store</option>{stores.map((store) => <option key={store.id} value={store.id}>{store.accountLabel}</option>)}
        </select></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Shopify channel name"><Input name="name" maxLength={80} required /></Field>
          <Field label="Shopify channel key"><Input name="key" placeholder="shopify-dev" maxLength={50} required /></Field>
          <Field label="Shopify customer account"><select name="customer" className={selectClass} required>
            <option value="">Choose customer</option>{view.customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
          </select></Field>
        </div>
        <div><Button type="submit" disabled={busy || !view.customers.length}>Create Shopify channel</Button></div>
      </form>}
    <Feedback notice={notice} />
  </Panel>;
}

function ShopifyWorkspace({ scope, row, detail, refresh }: { scope: Scope; row: Channel; detail: Detail; refresh: () => void }) {
  const { busy, notice, run } = useRequest();
  const [sku, setSku] = useState("");
  const [externalId, setExternalId] = useState("");
  const [catalog, setCatalog] = useState<NonNullable<Awaited<ReturnType<typeof getShopifyCatalogAction>>["data"]>>();
  const state = detail.shopifySync;
  if (!state) return null;
  const connected = row.connection?.status === "ACTIVE";
  const canPoll = connected && !row.queue.paused;
  function list(tab: "variants" | "locations", cursor?: string | null) {
    void run(() => getShopifyCatalogAction({ ...scope, tab, cursor, sku: tab === "variants" ? sku.trim() || undefined : undefined }), (data) => {
      setCatalog(data);
      return "Shopify catalog page loaded.";
    });
  }
  function poll(rescan: boolean) {
    void run(() => shopifyPollAction({ ...scope, rescan }), (data) => {
      refresh();
      return data.pollError ? { text: labels[data.pollError] ?? data.pollError, error: true }
        : data.cursor ? "Shopify checkpoint saved. The worker will continue the remaining pages." : "Shopify poll finished.";
    });
  }
  return <Panel title="Shopify sync">
    <p className="break-all text-sm">{row.connection?.accountLabel} · {row.connection?.status ?? "Connection unavailable"}</p>
    {!connected && <Link className="underline text-sm" href="/settings/connections">Open Connections to reconnect Shopify</Link>}
    <p className="text-sm">Last poll {date(state.lastPollAt)} · Next poll {date(state.nextPollAt)} · Completed checkpoint {date(state.watermark)}</p>
    {state.cursor && <p className="text-sm">A paged Shopify scan is in progress.</p>}
    {state.pollError && <p role="alert" className="text-sm text-destructive">{labels[state.pollError] ?? state.pollError}</p>}
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={busy || !canPoll} onClick={() => poll(false)}>Poll Shopify now</Button>
      <Button variant="outline" disabled={busy || !canPoll} onClick={() => poll(true)}>Rescan last 7 days</Button>
    </div>
    <form key={String(state.inventoryOn) + String(state.shipmentsOn)} className="grid gap-2" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void run(() => setShopifyWritesAction({ ...scope, inventoryOn: form.has("inventory"), shipmentsOn: form.has("shipments") }),
        () => { refresh(); return "Shopify write settings saved."; });
    }}>
      <label className="text-sm"><input name="inventory" type="checkbox" defaultChecked={state.inventoryOn} /> Publish available inventory to Shopify</label>
      <label className="text-sm"><input name="shipments" type="checkbox" defaultChecked={state.shipmentsOn} /> Export fulfillment and tracking to Shopify</label>
      <div><Button variant="outline" type="submit" disabled={busy}>Save Shopify write settings</Button></div>
    </form>
    <details className="grid gap-2">
      <summary className="cursor-pointer">Shopify catalog for mappings</summary>
      <div className="my-2 flex flex-wrap items-end gap-2">
        <Field label="Shopify SKU search"><Input value={sku} onChange={(event) => setSku(event.target.value)} /></Field>
        <Button type="button" variant="outline" disabled={busy || !connected} onClick={() => list("variants")}>Load Shopify variants</Button>
        <Button type="button" variant="outline" disabled={busy || !connected} onClick={() => list("locations")}>Load Shopify locations</Button>
      </div>
      {(catalog?.productVariants || catalog?.locations) && <p className="text-sm">Copy the ID into the matching field under Mappings.</p>}
      {catalog?.productVariants?.nodes.map((item) => <p className="break-all text-sm" key={item.id}>{item.displayName} · {item.sku || "No SKU"} · {item.inventoryItem.tracked ? "Tracked" : "Untracked"} · <code>{item.id}</code></p>)}
      {catalog?.locations?.nodes.map((item) => <p className="break-all text-sm" key={item.id}>{item.name} · {item.isActive ? "Active" : "Inactive"} · <code>{item.id}</code></p>)}
      {(catalog?.locations?.nodes.length === 0 || catalog?.productVariants?.nodes.length === 0) && <p className="text-sm">No Shopify catalog entries match.</p>}
      {catalog?.productVariants?.pageInfo.hasNextPage && <Button type="button" variant="outline" disabled={busy} onClick={() => list("variants", catalog.productVariants?.pageInfo.endCursor)}>Next variants</Button>}
      {catalog?.locations?.pageInfo.hasNextPage && <Button type="button" variant="outline" disabled={busy} onClick={() => list("locations", catalog.locations?.pageInfo.endCursor)}>Next locations</Button>}
    </details>
    <Field label="Shopify order ID"><Input value={externalId} onChange={(event) => setExternalId(event.target.value)} placeholder="Numeric Admin ID or Shopify order GID" /></Field>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={busy || !canPoll || !externalId.trim()} onClick={() => run(
        () => fetchShopifyOrderAction({ ...scope, externalId, apply: false }), (data) => {
          if (!("preview" in data) || !data.preview) return "No preview was returned.";
          const preview = data.preview;
          return preview.status === "CANCELLED" ? `${data.number} · Shopify cancellation`
            : `${data.number} · ${preview.lines.map((line) => `${line.quantity} × ${line.productName}`).join(", ")} · Total ${preview.total} · Shopify payment ${data.payment ?? "unknown"} · Shopify fulfillment ${data.providerFulfillment}`;
        },
      )}>Preview Shopify order</Button>
      <Button type="button" disabled={busy || !canPoll || !externalId.trim()} onClick={() => run(
        () => fetchShopifyOrderAction({ ...scope, externalId, apply: true }), (data) => {
          refresh();
          return "inbox" in data && data.inbox ? { text: data.inbox.message ?? labels[data.inbox.status], error: data.inbox.status === "EXCEPTION" } : "Shopify event queued.";
        },
      )}>Import Shopify order</Button>
    </div>
    <Feedback notice={notice} />
  </Panel>;
}

function ChannelWorkspace({ businessId }: { businessId: string }) {
  const [channelId, setChannelId] = useState<string>();
  const [view, setView] = useState<View>();
  const [selection, setSelection] = useState({ state: "ALL" as Filter, query: "" });
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState<string>();
  const { busy, notice, run } = useRequest();
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    getChannelSettingsAction({ businessId, channelId, orderState: selection.state, orderSearch: selection.query }).then((value) => {
      if (!active) return;
      setView(value.data ?? undefined);
      setLoadError(value.error ?? undefined);
    }).catch(() => { if (active) setLoadError("Channel settings could not be loaded."); });
    return () => { active = false; };
  }, [businessId, channelId, selection, revision]);
  if (loadError) return <div className="grid gap-2"><Feedback notice={{ error: true, text: loadError }} /><div><Button variant="outline" onClick={refresh}>Refresh channels</Button></div></div>;
  if (!view) return <p role="status">Loading channels…</p>;
  const row = view.channels.find((item) => item.id === channelId);
  const scope = row ? { businessId, channelId: row.id } : null;
  return <>
    <Panel title={view.fixturesEnabled ? "Fixture channels" : "Sales channels"}>
      {view.fixturesEnabled && <>
        <p className="text-sm text-muted-foreground">Import synthetic events and download inventory or shipment JSON in fixture mode.</p>
        <ChannelForm view={view} businessId={businessId} saved={(id) => { setChannelId(id); refresh(); }} />
      </>}
      <Field label="Active channel"><select className={selectClass} value={channelId ?? ""} onChange={(event) => {
        setChannelId(event.target.value || undefined); setSelection({ state: "ALL", query: "" });
      }}>
        <option value="">Select channel</option>
        {view.channels.map((channel) => <option key={channel.id} value={channel.id}>{channel.name} · {channel.connectionId ? "Shopify" : "Fixture"}{channel.queue.paused ? " (paused)" : ""}</option>)}
      </select></Field>
    </Panel>
    <NewShopifyChannel view={view} businessId={businessId} saved={(id) => { setChannelId(id); refresh(); }} />
    {scope && view.detail?.channelId !== scope.channelId && <p role="status">Loading channel details…</p>}
    {scope && row && view.detail?.channelId === scope.channelId && <div key={scope.channelId} className="grid gap-4">
      <Panel title={row.name}>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy || (row.queue.paused && !row.connectionId && !view.fixturesEnabled)} onClick={() => run(
            () => setChannelPausedAction({ ...scope, paused: !row.queue.paused }),
            (result) => { refresh(); return result.paused ? "Channel paused." : "Channel resumed."; },
          )}>{row.queue.paused ? "Resume channel" : "Pause channel"}</Button>
          <Button variant="outline" onClick={refresh}>Refresh channel</Button>
        </div>
        <Feedback notice={notice} />
        <details><summary className="cursor-pointer text-sm">Edit channel</summary>
          <ChannelForm row={row} view={view} businessId={businessId} saved={refresh} />
        </details>
      </Panel>
      <MappingForms scope={scope} view={view} detail={view.detail} refresh={refresh} />
      {view.detail.shopifySync ? <ShopifyWorkspace scope={scope} row={row} detail={view.detail} refresh={refresh} />
        : view.fixturesEnabled ? <ImportForm scope={scope} currency={view.currency} detail={view.detail} refresh={refresh} />
          : <p className="text-sm text-muted-foreground">Fixture imports are disabled in this environment.</p>}
      <Inbox scope={scope} detail={view.detail} refresh={refresh} />
      <Orders detail={view.detail} filter={(state, query) => setSelection({ state, query })} />
      <Publications scope={scope} detail={view.detail} paused={row.queue.paused} refresh={refresh} />
    </div>}
  </>;
}

export default function ChannelsPage() {
  const { businessId } = useCurrentBusiness();
  return <main className="mx-auto grid w-full min-w-0 max-w-6xl gap-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h1 className="text-2xl font-semibold">Channels</h1>
      <Button asChild variant="outline"><Link href="/bills">Back to billing</Link></Button>
    </div>
    {businessId ? <ChannelWorkspace key={businessId} businessId={businessId} /> : <p>Select a business to manage channels.</p>}
  </main>;
}
