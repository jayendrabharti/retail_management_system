"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  approveEdiOutboundAction, createEdiPartnerAction, createFixtureAckAction, getEdiMessageAction, getEdiWorkspaceAction,
  importEdiFixtureAction, previewEdiOutboundAction, replayEdiMessageAction, saveEdiMappingAction, setEdiPartnerPausedAction,
} from "@/actions/edi";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ediCodes, needsCorrectedFixture, rawLimit, sourceKind, type SourceSelection } from "@/lib/edi/contracts";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

type View = NonNullable<Awaited<ReturnType<typeof getEdiWorkspaceAction>>["data"]>;
type Detail = NonNullable<Awaited<ReturnType<typeof getEdiMessageAction>>["data"]>;
type Partner = View["partners"][number];
type Notice = { error: boolean; text: string };
type Task<T> = () => Promise<{ data: T | null; error: string | null }>;
const selectStyle = "min-w-0 rounded-md border bg-background px-3 py-2 text-sm";
const labels: Record<string, string> = {
  DRAFT: "Draft", QUEUED: "Queued", APPLIED: "Processed", DUPLICATE: "Duplicate",
  AWAITING_ACK: "Awaiting acknowledgment", ACKNOWLEDGED: "Acknowledged", REJECTED: "Rejected",
  ACK_TIMEOUT: "Acknowledgment overdue", EXCEPTION: "Exception",
};
const text = (fields: FormData, key: string) => String(fields.get(key) ?? "");
const clock = (date: Date | null) => date ? new Date(date).toLocaleString() : "—";
function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="grid gap-3">{children}</CardContent></Card>;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1 text-sm font-medium">{label}{children}</label>;
}
function Feedback({ notice }: { notice?: Notice }) {
  return notice ? <p role={notice.error ? "alert" : "status"} className={notice.error ? "text-sm text-destructive" : "text-sm"}>{notice.text}</p> : null;
}

function useAction() {
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  async function run<T>(request: Task<T>, done: (record: T) => string) {
    setWorking(true);
    setNotice(undefined);
    try {
      const result = await request();
      setNotice(result.data ? { error: false, text: done(result.data) }
        : { error: true, text: result.error ?? "Unable to complete the EDI request" });
    } catch {
      setNotice({ error: true, text: "The EDI request could not be confirmed. Refresh before trying again." });
    } finally {
      setWorking(false);
    }
  }
  return { working, notice, run };
}

function PartnerForm({ view, businessId, onCreate }: { view: View; businessId: string; onCreate: (id: string) => void }) {
  const { working, notice, run } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void run(() => createEdiPartnerAction({ businessId, name: text(fields, "name"), senderId: text(fields, "sender"),
      receiverId: text(fields, "receiver"), locationCode: text(fields, "location"), warehouseId: text(fields, "warehouse"),
      customerId: text(fields, "customer"), vendorId: text(fields, "vendor") || undefined, ackSeconds: Number(text(fields, "deadline")) }),
    ({ id }) => { onCreate(id); return "Local test partner created. Save the item mapping, then resume the partner."; });
  }
  return <Panel title="Create local test partner">
    <p className="text-sm text-muted-foreground">Use synthetic documents and the local test mailbox. This profile uses SEED-EDI-FIXTURE/1.</p>
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
      <Field label="Partner name"><Input name="name" maxLength={80} required /></Field>
      <Field label="Acknowledgment deadline in seconds"><Input name="deadline" type="number" min={5} max={86400} defaultValue={60} required /></Field>
      <Field label="SEED sender ID"><Input name="sender" placeholder="SEED-TEST" maxLength={100} required /></Field>
      <Field label="Partner ID"><Input name="receiver" placeholder="3PL-TEST" maxLength={100} required /></Field>
      <Field label="Partner location code"><Input name="location" placeholder="DC-01" maxLength={100} required /></Field>
      <Field label="Warehouse"><select name="warehouse" required className={selectStyle}><option value="">Choose warehouse</option>
        {view.warehouses.map((row) => <option key={row.id} value={row.id}>{row.name} ({row.code})</option>)}</select></Field>
      <Field label="Customer account"><select name="customer" required className={selectStyle}><option value="">Choose customer</option>
        {view.parties.filter((row) => row.type === "CUSTOMER" || row.type === "BOTH").map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
      <Field label="Vendor account for purchase orders"><select name="vendor" className={selectStyle}><option value="">No vendor</option>
        {view.parties.filter((row) => row.type === "SUPPLIER" || row.type === "BOTH").map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
      <div><Button disabled={working}>{working ? "Creating…" : "Create test partner"}</Button></div>
    </form>
    <Feedback notice={notice} />
  </Panel>;
}

function MappingForm({ view, partner, refresh }: { view: View; partner: Partner; refresh: () => void }) {
  const [items, setItems] = useState(view.mapping.map(({ productId, externalSku }) => ({ productId, externalSku })));
  const { working, notice, run } = useAction();
  return <Panel title={`Item mapping · Version ${partner.mappingVersion}`}>
    <p className="text-sm text-muted-foreground">Pair each partner SKU with a tracked SEED product. Saving creates a version for future messages.</p>
    <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const externalSku = text(fields, "sku").trim();
      const productId = text(fields, "product");
      if (!externalSku || !productId) return;
      setItems((previous) => [...previous.filter((row) => row.externalSku !== externalSku), { productId, externalSku }]);
      event.currentTarget.reset();
    }}>
      <Field label="Partner SKU"><Input name="sku" maxLength={100} required /></Field>
      <Field label="SEED product"><select name="product" required className={selectStyle}><option value="">Choose product</option>
        {view.products.map((row) => <option key={row.id} value={row.id}>{row.sku} · {row.name}</option>)}</select></Field>
      <Button variant="outline" disabled={working}>Add or replace SKU</Button>
    </form>
    {items.length === 0 && <p className="text-sm">No SKUs mapped.</p>}
    <ul className="grid gap-1">
      {items.map((item) => <li className="flex flex-wrap items-center gap-2 text-sm" key={item.externalSku}>
        <span>{item.externalSku} → {view.products.find(({ id }) => id === item.productId)?.sku ?? "Unavailable product"}</span>
        <Button size="sm" variant="ghost" onClick={() => setItems((rows) => rows.filter((row) => row.externalSku !== item.externalSku))}>Remove</Button>
      </li>)}
    </ul>
    <div><Button disabled={working} onClick={() => void run(() => saveEdiMappingAction({
      businessId: partner.businessId, partnerId: partner.id, expectedVersion: partner.mappingVersion, items,
    }), ({ version }) => { refresh(); return `Mapping version ${version} saved.`; })}>Save mapping version</Button></div>
    <Feedback notice={notice} />
  </Panel>;
}

function SourceSelect({ view, label, mode, kind }: { view: View; label: string; mode: "outbound" | "inbound"; kind?: string }) {
  const sources = view.sources.filter((item) => kind ? item.source === kind : mode === "outbound" || !["SALE", "PURCHASE"].includes(item.source));
  return <Field label={label}><select name="source" className={selectStyle} required={mode === "outbound"}>
    <option value="">{mode === "inbound" ? "No source selected" : "Choose a SEED document"}</option>
    {sources.map((row) => <option key={row.source + row.id} value={row.source + "|" + row.id}>{row.label}</option>)}
  </select></Field>;
}

function selectedSource(fields: FormData): SourceSelection | undefined {
  const [type, sourceId] = text(fields, "source").split("|");
  const source = sourceKind.safeParse(type);
  return source.success && sourceId ? { source: source.data, sourceId } : undefined;
}

function ExchangeForms({ view, partner, open }: { view: View; partner: Partner; open: (id: string) => void }) {
  const outbound = useAction();
  const inbound = useAction();
  const [raw, setRaw] = useState("");
  const [fileError, setFileError] = useState("");
  const [request, setRequest] = useState<{ key: string; id: string }>();
  const scope = { businessId: partner.businessId, partnerId: partner.id };
  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const selected = selectedSource(new FormData(event.currentTarget));
    if (!selected) return;
    const key = selected.source + selected.sourceId;
    const requestId = request?.key === key ? request.id : crypto.randomUUID();
    setRequest({ id: requestId, key });
    void outbound.run(() => previewEdiOutboundAction({ ...scope, ...selected, requestId }),
      ({ id }) => { setRequest(undefined); open(id); return "Preview saved. Review the details before approval."; });
  }
  function receive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const selected = selectedSource(new FormData(event.currentTarget));
    void inbound.run(() => importEdiFixtureAction({ ...scope, selected, raw }),
      ({ id }) => { open(id); return "Message recorded. Open its details for validation results."; });
  }
  return <div className="grid gap-4 md:grid-cols-2">
    <Panel title="Outbound preview">
      {view.sources.length ? <form onSubmit={preview} className="grid gap-2">
        <SourceSelect view={view} label="SEED document" mode="outbound" />
        <div><Button disabled={outbound.working}>Create preview</Button></div>
      </form> : <p className="text-sm">No sales, purchases, issued invoices or shipped packages match this partner.</p>}
      <Feedback notice={outbound.notice} />
    </Panel>
    <Panel title="Import a local fixture">
      <form onSubmit={receive} className="grid gap-2">
        <Field label="Fixture file"><Input type="file" accept=".txt,.json,text/plain,application/json" onChange={async (event) => {
          const file = event.target.files?.[0];
          setFileError("");
          if (!file) return;
          if (file.size > rawLimit) { setFileError("Choose a file of at most 48 KB."); return; }
          try { setRaw(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())); }
          catch { setFileError("Choose a UTF-8 text file."); }
        }} /></Field>
        {fileError && <p className="text-sm text-destructive" role="alert">{fileError}</p>}
        <Field label="Fixture text"><textarea required value={raw} maxLength={rawLimit} rows={5} spellCheck={false}
          onChange={(event) => setRaw(event.target.value)} className="rounded-md border bg-background p-2 font-mono text-sm" /></Field>
        <SourceSelect view={view} label="Matching SEED invoice or package, if applicable" mode="inbound" />
        <div><Button disabled={inbound.working}>Queue fixture import</Button></div>
      </form>
      <Feedback notice={inbound.notice} />
    </Panel>
  </div>;
}

function MessageDetail({ view, partner, detail, refresh }: { view: View; partner: Partner; detail: Detail; refresh: () => void }) {
  const { working, notice, run } = useAction();
  const scope = { businessId: partner.businessId, partnerId: partner.id, messageId: detail.id };
  function retry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void run(() => replayEdiMessageAction({ ...scope, useLatestMapping: fields.has("latest"), selected: selectedSource(fields) }),
      ({ state }) => { refresh(); return labels[state] ?? state; });
  }
  const canAck = ["AWAITING_ACK", "ACK_TIMEOUT"].includes(detail.state);
  const needsCorrection = detail.state === "EXCEPTION" && needsCorrectedFixture(detail.code);
  const rawAvailable = new Date(detail.rawExpiresAt) > new Date();
  const canRetry = rawAvailable && (detail.state === "ACK_TIMEOUT" || (detail.state === "EXCEPTION" && !needsCorrection));
  return <Panel title={`Message ${detail.documentRef}`}>
    <p className="break-all text-sm">{detail.direction === "INBOUND" ? "Inbound" : "Outbound"} · {detail.kind} · {labels[detail.state]}</p>
    <p className="text-sm">Control ID <span className="break-all font-mono">{detail.controlId}</span></p>
    {detail.code && <p className="text-sm">{ediCodes[detail.code] ?? detail.code}</p>}
    {needsCorrection && <p className="text-sm">Import corrected fixture text with a fresh control ID.</p>}
    {!rawAvailable && <p className="text-sm">The raw fixture expired. Use the message history to reconcile the exchange.</p>}
    <p className="text-sm">Mapping version {detail.mappingVersion} · Processing version {detail.processVersion}</p>
    <p className="text-sm">Sent {clock(detail.sentAt)} · Acknowledgment due {clock(detail.ackDueAt)} · Acknowledged {clock(detail.acknowledgedAt)}</p>
    {detail.receipt && <p className="text-sm">Local mailbox received {clock(detail.receipt.receivedAt)} · Transmissions {detail.receipt.transmissions}</p>}
    {detail.summary && <details className="text-sm" open={detail.state === "DRAFT"}><summary className="cursor-pointer">Document preview</summary>
      <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3">{JSON.stringify(detail.summary, null, 2)}</pre>
    </details>}
    <div className="flex flex-wrap gap-2">
      {rawAvailable && <Button variant="outline" asChild>
        <Link href={`/settings/edi/${partner.id}/raw/${detail.id}`} prefetch={false}>Download raw fixture</Link></Button>}
      {detail.invoiceId && <Button variant="outline" asChild><Link href={`/bills/documents/${detail.invoiceId}`} target="_blank" rel="noopener">Open issued invoice</Link></Button>}
      {detail.packageId && <Button variant="outline" asChild><Link href="/inventory/packing">Open Packing &amp; shipments</Link></Button>}
      {detail.saleId && <Button variant="outline" asChild><Link href="/bills">Open Billing</Link></Button>}
      {detail.purchaseId && !detail.saleId && <Button variant="outline" asChild><Link href="/bills">Open Billing</Link></Button>}
      {detail.state === "DRAFT" && <Button disabled={!view.enabled || working} onClick={() => void run(
        () => approveEdiOutboundAction(scope), ({ state }) => { refresh(); return labels[state] ?? state; },
      )}>Approve and queue</Button>}
      {canAck && (["ACCEPTED", "REJECTED"] as const).map((disposition) => <Button variant="outline" key={disposition} disabled={!view.enabled || working}
        onClick={() => void run(() => createFixtureAckAction({ ...scope, disposition }),
          () => { refresh(); return "Test acknowledgment queued for validation."; })}>
        {disposition === "ACCEPTED" ? "Queue test acceptance" : "Queue test rejection"}</Button>)}
    </div>
    {canRetry && view.enabled && <form className="grid gap-2" onSubmit={retry}>
      {detail.direction === "INBOUND" && <label className="flex items-center gap-2 text-sm"><input name="latest" type="checkbox" defaultChecked />Use latest mapping version</label>}
      {detail.direction === "INBOUND" && ["INVOICE", "SHIPMENT", "STATUS"].includes(detail.kind) && <SourceSelect view={view}
        label="Replace selected SEED source" mode="inbound" kind={detail.kind} />}
      <div><Button disabled={working}>Retry message</Button></div>
    </form>}
    <Feedback notice={notice} />
    <details className="text-sm"><summary className="cursor-pointer">Validation and acknowledgment history</summary>
      <ul>{detail.history.map((row) => <li key={row.id}>{clock(row.occurredAt)} · {ediCodes[row.code] ?? row.code} · v{row.version}
        {row.relatedId ? ` · Reference ${row.relatedId}` : ""}</li>)}</ul>
    </details>
    <details className="text-sm"><summary className="cursor-pointer">Worker attempts</summary>
      {detail.jobs.length === 0 && <p>No jobs queued.</p>}
      {detail.jobs.map((job) => <div key={job.id} className="py-1">
        <p>{job.kind.replaceAll("_", " ").toLowerCase()} · {job.status}{job.status === "READY" ? ` · Next run ${clock(job.nextRunAt)}` : ""}</p>
        <ul>{job.attempts.map((attempt) => <li key={attempt.id}>{clock(attempt.startedAt)} · Cycle {attempt.cycle} · {attempt.status}
          {attempt.code ? ` · ${ediCodes[attempt.code] ?? attempt.code}` : ""}</li>)}</ul></div>)}
    </details>
  </Panel>;
}

function PartnerWorkspace({ view, partner, refresh, before, paginate, exceptionsOnly, onFilter }: {
  view: View; partner: Partner; refresh: () => void; before?: string; paginate: (before?: string) => void;
  exceptionsOnly: boolean; onFilter: (enabled: boolean) => void;
}) {
  const [messageId, setMessageId] = useState("");
  const [detail, setDetail] = useState<Detail>();
  const [detailError, setDetailError] = useState("");
  const [detailVersion, setDetailVersion] = useState(0);
  const { working, notice, run } = useAction();
  const { businessId, id: partnerId } = partner;
  useEffect(() => {
    if (!messageId) return;
    let current = true;
    void getEdiMessageAction({ businessId, partnerId, messageId }).then((result) => {
      if (current) { setDetail(result.data ?? undefined); setDetailError(result.error ?? ""); }
    }).catch(() => { if (current) setDetailError("Could not load message details."); });
    return () => { current = false; };
  }, [businessId, partnerId, messageId, detailVersion]);
  function open(id: string) {
    setDetail(undefined);
    setDetailError("");
    setMessageId(id);
    setDetailVersion((old) => old + 1);
    if (before) paginate();
    else refresh();
  }
  function update() {
    refresh();
    setDetailVersion((old) => old + 1);
  }
  return <>
    <Panel title={partner.name}>
      <p className="text-sm">Local test mailbox · {partner.queue.paused ? "Paused" : "Active"} · {partner.senderId} → {partner.receiverId} · {partner.locationCode}</p>
      <div><Button variant="outline" disabled={working || (!view.enabled && partner.queue.paused)} onClick={() => void run(
        () => setEdiPartnerPausedAction({ businessId, partnerId, paused: !partner.queue.paused }),
        ({ paused }) => { update(); return paused ? "Partner paused." : "Partner resumed."; },
      )}>{partner.queue.paused ? "Resume partner" : "Pause partner"}</Button></div>
      <Feedback notice={notice} />
    </Panel>
    {view.enabled && <>
      <MappingForm key={partner.mappingVersion} view={view} partner={partner} refresh={refresh} />
      <ExchangeForms view={view} partner={partner} open={open} />
    </>}
    <Panel title="Message history">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={update}>Refresh messages</Button>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={exceptionsOnly} onChange={(event) => onFilter(event.target.checked)} />Exceptions only
        </label>
        {before && <Button size="sm" variant="outline" onClick={() => paginate()}>Latest messages</Button>}
        {view.next && <Button size="sm" variant="outline" onClick={() => paginate(view.next!)}>Older messages</Button>}
      </div>
      {view.messages.length === 0 ? <p className="text-sm">{exceptionsOnly ? "No exceptions on this page." : "No exchanges recorded."}</p> : <ul className="divide-y">
        {view.messages.map((row) => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <div className="min-w-0"><p className="break-all font-medium">{row.documentRef}</p>
            <p>{row.direction === "INBOUND" ? "Inbound" : "Outbound"} · {row.kind} · {labels[row.state]} · v{row.processVersion}</p>
            {row.code && <p className="text-muted-foreground">{ediCodes[row.code] ?? row.code}</p>}</div>
          <Button size="sm" variant="outline" onClick={() => { setDetail(undefined); setDetailError(""); setMessageId(row.id); setDetailVersion((old) => old + 1); }}>
            View message<span className="sr-only"> {row.documentRef}</span></Button>
        </li>)}
      </ul>}
    </Panel>
    {detailError && <p role="alert" className="text-sm text-destructive">{detailError}</p>}
    {messageId && !detail && !detailError && <p role="status" className="text-sm">Loading message…</p>}
    {detail && <MessageDetail key={detail.id} view={view} partner={partner} detail={detail} refresh={update} />}
  </>;
}

export default function EdiPage() {
  const { businessId } = useCurrentBusiness();
  return businessId ? <EdiWorkspace key={businessId} businessId={businessId} />
    : <div className="p-6"><h1 className="text-2xl font-semibold">EDI exchanges</h1><p className="text-sm">Select a business to continue.</p></div>;
}

function EdiWorkspace({ businessId }: { businessId: string }) {
  const [partnerId, setPartnerId] = useState("");
  const [before, setBefore] = useState<string>();
  const [exceptionsOnly, setExceptionsOnly] = useState(false);
  const [view, setView] = useState<View>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((previous) => previous + 1);
  useEffect(() => {
    let current = true;
    void getEdiWorkspaceAction({ businessId, partnerId: partnerId || undefined, before, exceptionsOnly }).then((result) => {
      if (current) { setView(result.data ?? undefined); setError(result.error ?? ""); }
    }).catch(() => { if (current) setError("Could not load the EDI workspace."); });
    return () => { current = false; };
  }, [businessId, partnerId, before, exceptionsOnly, revision]);
  function select(id: string) { setView(undefined); setError(""); setPartnerId(id); setBefore(undefined); setExceptionsOnly(false); }
  function filter(enabled: boolean) { setExceptionsOnly(enabled); setBefore(undefined); }
  const partner = view?.partners.find(({ id }) => id === partnerId);
  return <main className="mx-auto grid max-w-5xl gap-4 p-4 sm:p-6">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-semibold">EDI exchanges</h1>
      <Button variant="outline" asChild><Link href="/settings">Business Settings</Link></Button>
    </header>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!view && !error && <p role="status" className="text-sm">Loading EDI exchanges…</p>}
    {view && <>
      {!view.enabled && <p className="text-sm">The local fixture transport is disabled. Set SEED_EDI_TEST_ENABLED=1 on the isolated workspace to run exchanges.</p>}
      {view.enabled && <PartnerForm view={view} businessId={businessId} onCreate={select} />}
      <Field label="Trading partner"><select value={partnerId} onChange={(event) => select(event.target.value)} className={selectStyle}>
        <option value="">Choose a trading partner</option>
        {view.partners.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></Field>
      {!view.partners.length && <p className="text-sm">No trading partners configured.</p>}
      {partner && <PartnerWorkspace key={partner.id} view={view} partner={partner} refresh={refresh} before={before} paginate={setBefore}
        exceptionsOnly={exceptionsOnly} onFilter={filter} />}
    </>}
  </main>;
}
