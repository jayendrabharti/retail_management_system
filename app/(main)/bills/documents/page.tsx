"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { getDocumentSetupAction, getDocumentSourceAction, getDocumentSourcesAction, issueDocumentAction,
  saveDocumentTemplateAction, setDocumentDefaultAction } from "@/actions/documents";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { columns, documentKind, documentLabels, gallery, gallerySettings, physicalColumns, renderDocument,
  sampleDocument, templateSettings, type Column, type DocumentKind, type DocumentSnapshot, type TemplateSettings, type TemplateSnapshot } from "@/lib/document-layout";
import { useWorkflowWrite } from "@/lib/use-workflow-write";
import { InitialTagFields, ReportingTagLink } from "@/components/reporting-tag-fields";
import { readOptionalTagFields } from "@/lib/reporting-tags";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

type Setup = NonNullable<Awaited<ReturnType<typeof getDocumentSetupAction>>["data"]>;
type Sources = NonNullable<Awaited<ReturnType<typeof getDocumentSourcesAction>>["data"]>;
type Source = NonNullable<Awaited<ReturnType<typeof getDocumentSourceAction>>["data"]>;
type SourceType = Parameters<typeof getDocumentSourceAction>[0]["sourceType"];
type Selection = { kind: DocumentKind; warehouseId?: string; sourceType?: SourceType; sourceId?: string };
const select = "border-input bg-background h-9 min-w-0 rounded-md border px-3 text-sm";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1 text-sm font-medium">{label}{children}</label>;
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="grid gap-3">{children}</CardContent></Card>;
}

function Preview({ doc, template }: { doc: DocumentSnapshot; template: TemplateSnapshot }) {
  const valid = templateSettings.safeParse(template.settings);
  if (!valid.success) return <p role="status" className="text-muted-foreground text-sm">Complete the template settings to see the preview.</p>;
  return <iframe title={`${documentLabels[doc.kind]} preview`} className="h-[32rem] w-full rounded-md border bg-white" sandbox=""
    srcDoc={renderDocument(doc, { ...template, settings: valid.data }, { notice: "Preview" })} />;
}

function Editor({ kind, setup, refresh }: { kind: DocumentKind; setup: Setup; refresh: () => void }) {
  const [draft, setDraft] = useState<TemplateSnapshot>(setup.defaultTemplate);
  const [newId, setNewId] = useState<string>();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const settings = draft.settings;
  const existing = setup.templates.find((row) => row.id === draft.id);
  const dirty = !existing || JSON.stringify(existing) !== JSON.stringify(draft);
  const allowed = kind === "PACKING_SLIP" ? physicalColumns : Object.keys(columns) as Column[];

  function change<K extends keyof TemplateSettings>(key: K, value: TemplateSettings[K]) {
    setDraft((current) => ({ ...current, settings: { ...current.settings, [key]: value } }));
  }

  function selectDraft(next: TemplateSnapshot) {
    setDraft(next);
    setFeedback(undefined);
    setNewId(undefined);
  }

  function move(index: number, offset: -1 | 1) {
    const next = [...settings.columns];
    const destination = index + offset;
    [next[index], next[destination]] = [next[destination], next[index]];
    change("columns", next);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const id = draft.id ?? newId ?? crypto.randomUUID();
    if (!draft.id) setNewId(id);
    setPending(true);
    setFeedback(undefined);
    try {
      const saved = await saveDocumentTemplateAction({ kind, id, version: draft.id ? draft.version : undefined,
        name: draft.name, settings });
      if (!saved.data) { setFeedback({ text: saved.error ?? "Template could not be saved.", error: true }); return; }
      selectDraft(saved.data);
      setFeedback({ text: "Template saved", error: false });
      refresh();
    } catch { setFeedback({ text: "The template request could not be confirmed. Try again.", error: true }); }
    finally { setPending(false); }
  }

  async function setDefault() {
    if (!draft.id || pending || dirty) return;
    setPending(true);
    try {
      const result = await setDocumentDefaultAction({ kind, templateId: draft.id });
      setFeedback({ text: result.error ?? `Default set for ${documentLabels[kind].toLowerCase()}`, error: !!result.error });
      if (!result.error) refresh();
    } catch { setFeedback({ text: "The default request could not be confirmed. Try again.", error: true }); }
    finally { setPending(false); }
  }

  return <div className="grid items-start gap-4 lg:grid-cols-2">
    <div className="grid gap-4">
      <Panel title="Template gallery">
        <div className="grid gap-2 sm:grid-cols-3">{gallery.map((preset) => <Button key={preset.layout} type="button" variant="outline" disabled={pending}
          onClick={() => selectDraft({ id: null, version: 1, name: `${preset.name} ${documentLabels[kind].toLowerCase()}`, settings: gallerySettings(kind, preset.layout) })}>
          {preset.name}</Button>)}</div>
        <Field label="Saved templates"><select className={select} disabled={pending} value={draft.id ?? ""} onChange={(event) => {
          const row = setup.templates.find((template) => template.id === event.target.value);
          if (row) selectDraft(row);
        }}><option value="" disabled>Choose a saved template</option>
          {setup.templates.map((row) => <option key={row.id} value={row.id!}>{row.name}{row.id === setup.defaultTemplate.id ? " (default)" : ""}</option>)}
        </select></Field>
        <p className="text-muted-foreground text-sm">Default: {setup.defaultTemplate.name}{!setup.defaultTemplate.id && " (gallery)"}</p>
        {draft.id && <Button className="justify-self-start" variant="outline" disabled={pending} onClick={() =>
          selectDraft({ ...draft, id: null, version: 1, name: `${draft.name.slice(0, 73)} copy` })}>Duplicate template</Button>}
      </Panel>
      <Panel title={draft.id ? "Edit template" : "Create template"}>
        <form onSubmit={save} className="grid gap-3"><fieldset disabled={pending} className="grid gap-3">
          <Field label="Template name"><Input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} required maxLength={80} /></Field>
          <div className="grid gap-2 sm:grid-cols-3">
            <Field label="Layout"><select className={select} value={settings.layout} onChange={(event) => change("layout", event.target.value as TemplateSettings["layout"])}>
              {gallery.map(({ layout, name }) => <option key={layout} value={layout}>{name}</option>)}
            </select></Field>
            <Field label="Font"><select className={select} value={settings.font} onChange={(event) => change("font", event.target.value as TemplateSettings["font"])}>
              <option value="sans">Sans serif</option><option value="serif">Serif</option><option value="mono">Monospace</option>
            </select></Field>
            <Field label="Accent color"><Input type="color" value={settings.accent} onChange={(event) => change("accent", event.target.value)} /></Field>
          </div>
          <Field label="Brand name"><Input maxLength={120} value={settings.brandName} onChange={(event) => change("brandName", event.target.value)} placeholder="Business name" /></Field>
          <Field label="Tagline"><Input maxLength={160} value={settings.tagline} onChange={(event) => change("tagline", event.target.value)} /></Field>
          <Field label="Brand contact details"><Textarea maxLength={400} value={settings.contact} onChange={(event) => change("contact", event.target.value)} /></Field>
          <Field label="Template notes"><Textarea maxLength={1000} value={settings.notes} onChange={(event) => change("notes", event.target.value)} /></Field>
          <Field label="Template terms"><Textarea maxLength={1600} value={settings.terms} onChange={(event) => change("terms", event.target.value)} /></Field>
          <fieldset className="grid gap-1 text-sm"><legend className="mb-1 font-medium">Field visibility</legend>
            {([ ["showParty", "Show customer or supplier details"], ["showWarehouse", "Show warehouse"], ["showSourceNotes", "Show source notes"] ] as const)
              .map(([key, label]) => <label className="flex items-center gap-2" key={key}><input type="checkbox" checked={settings[key]}
                onChange={(event) => change(key, event.target.checked)} />{label}</label>)}
          </fieldset>
          <fieldset className="grid gap-2 text-sm"><legend className="mb-1 font-medium">Item columns</legend>
            <ol className="grid gap-1">{settings.columns.map((key, index) => <li key={key} className="flex flex-wrap items-center gap-2">
              <span className="mr-auto">{columns[key]}</span>
              <Button type="button" size="sm" variant="outline" disabled={index === 0} aria-label={`Move ${columns[key]} up`} onClick={() => move(index, -1)}>Up</Button>
              <Button type="button" size="sm" variant="outline" disabled={index === settings.columns.length - 1} aria-label={`Move ${columns[key]} down`} onClick={() => move(index, 1)}>Down</Button>
              {key !== "item" && key !== "quantity" && <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${columns[key]}`}
                onClick={() => change("columns", settings.columns.filter((value) => value !== key))}>Remove</Button>}
            </li>)}</ol>
            <Field label="Add column"><select className={select} value="" onChange={(event) => {
              if (event.target.value) change("columns", [...settings.columns, event.target.value as Column]);
            }}><option value="">Choose a column</option>{allowed.filter((key) => !settings.columns.includes(key))
              .map((key) => <option key={key} value={key}>{columns[key]}</option>)}</select></Field>
          </fieldset>
          <div className="flex flex-wrap gap-2"><Button disabled={!dirty}>{pending ? "Saving…" : "Save template"}</Button>
            <Button type="button" variant="outline" disabled={dirty || draft.id === setup.defaultTemplate.id} onClick={setDefault}>Set as default</Button></div>
        </fieldset></form>
        {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-destructive text-sm" : "text-sm"}>{feedback.text}</p>}
      </Panel>
    </div>
    <Panel title="Sample preview"><Preview doc={sampleDocument(kind)} template={draft} /></Panel>
  </div>;
}

function IssuedLinks({ rows, invoice }: { rows: Sources["recent"]; invoice: boolean }) {
  return <ul className="grid gap-2 text-sm">{rows.map((row) => {
    const url = `/bills/documents/${encodeURIComponent(row.id)}`;
    return <li key={row.id} className="flex flex-wrap items-center gap-2"><span>{row.number} · Revision {row.revision} · {new Date(row.issuedAt).toLocaleDateString()}</span>
      <a className="underline" href={url} target="_blank" rel="noopener noreferrer">Print</a>
      <a className="underline" href={`${url}?download=pdf`}>Download PDF</a>
      {invoice && <ReportingTagLink target="INVOICE" recordId={row.id} />}</li>;
  })}</ul>;
}

function Issuer({ selection, setup, refreshTemplates }: { selection: Selection; setup: Setup; refreshTemplates: () => void }) {
  const { kind } = selection;
  const [warehouseId, setWarehouseId] = useState(selection.warehouseId ?? "");
  const [sourceKey, setSourceKey] = useState(selection.sourceType && selection.sourceId ? `${selection.sourceType}:${selection.sourceId}` : "");
  const [templateId, setTemplateId] = useState("");
  const [sources, setSources] = useState<Sources>();
  const [source, setSource] = useState<Source>();
  const [loadingList, setLoadingList] = useState(false);
  const [loadingSource, setLoadingSource] = useState(false);
  const [error, setError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [reason, setReason] = useState("");
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  const { run, pending } = useWorkflowWrite(refresh);
  const template = setup.templates.find((row) => row.id === templateId) ?? setup.defaultTemplate;

  useEffect(() => {
    setSources(undefined);
    setError("");
    if (!warehouseId) { setLoadingList(false); return; }
    let active = true;
    setLoadingList(true);
    getDocumentSourcesAction({ kind, warehouseId }).then((result) => {
      if (active) { setSources(result.data ?? undefined); setError(result.error ?? ""); }
    }).catch(() => { if (active) setError("Sources could not be loaded. Refresh to try again."); })
      .finally(() => { if (active) setLoadingList(false); });
    return () => { active = false; };
  }, [warehouseId, kind, version]);

  useEffect(() => {
    setSource(undefined);
    setPreviewError("");
    if (!warehouseId || !sourceKey) { setLoadingSource(false); return; }
    let active = true;
    setLoadingSource(true);
    const index = sourceKey.indexOf(":");
    getDocumentSourceAction({ kind, warehouseId, sourceType: sourceKey.slice(0, index) as SourceType, sourceId: sourceKey.slice(index + 1) })
      .then((result) => { if (active) { setSource(result.data ?? undefined); setPreviewError(result.error ?? ""); } })
      .catch(() => { if (active) setPreviewError("The document preview could not be loaded."); })
      .finally(() => { if (active) setLoadingSource(false); });
    return () => { active = false; };
  }, [warehouseId, kind, sourceKey, version]);

  function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!source?.issuable || !sourceKey || loadingSource) return;
    const index = sourceKey.indexOf(":");
    const prior = source.issued[0];
    void run({ kind, warehouseId, sourceType: sourceKey.slice(0, index) as SourceType, sourceId: sourceKey.slice(index + 1),
      templateId: template.id, templateVersion: template.version, sourceVersion: source.sourceVersion,
      tagValueIds: kind === "INVOICE" ? readOptionalTagFields(new FormData(event.currentTarget), "INVOICE") : undefined,
      ...(prior ? { replacesId: prior.id, reason: reason.trim() } : {}) },
    async (request) => {
      const result = await issueDocumentAction(request);
      return { applied: result.data?.applied ?? false, error: result.error };
    }, prior ? "Replacement issued" : "Document issued", () => setReason(""));
  }

  return <div className="grid items-start gap-4 lg:grid-cols-2"><div className="grid gap-4">
    <Panel title="Issue a document">
      <Field label="Document warehouse"><select value={warehouseId} className={select} disabled={pending} onChange={(event) => {
        setWarehouseId(event.target.value); setSourceKey(""); setSources(undefined); setSource(undefined); setReason("");
      }}><option value="">Choose a warehouse</option>{setup.warehouses.map((row) => <option key={row.id} value={row.id}>{row.name} ({row.code})</option>)}</select></Field>
      {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
      {loadingList && <p role="status" className="text-muted-foreground text-sm">Loading document sources…</p>}
      {warehouseId && sources && !sources.sources.length && <p className="text-muted-foreground text-sm">No sources of this type are available in this warehouse.</p>}
      {warehouseId && (sourceKey || !!sources?.sources.length) && <Field label="Document source"><select value={sourceKey} className={select} disabled={pending}
        onChange={(event) => { setSourceKey(event.target.value); setSource(undefined); setReason(""); }}>
        <option value="">Choose a source</option>
        {sourceKey && !sources?.sources.some((row) => `${row.type}:${row.id}` === sourceKey) && <option value={sourceKey}>{source?.document.source ?? "Linked source"}</option>}
        {sources?.sources.map((row) => <option key={`${row.type}:${row.id}`} value={`${row.type}:${row.id}`}>{row.label}</option>)}
      </select></Field>}
      <Field label="Template for this document"><select className={select} value={templateId} disabled={pending} onChange={(event) => setTemplateId(event.target.value)}>
        <option value="">Default · {setup.defaultTemplate.name}</option>{setup.templates.map((row) => <option key={row.id} value={row.id!}>{row.name}</option>)}
      </select></Field>
      {loadingSource && <p role="status" className="text-muted-foreground text-sm">Loading preview…</p>}
      {previewError && <p role="alert" className="text-destructive text-sm">{previewError}</p>}
      {source && <>
        {!source.issuable && <p className="text-muted-foreground text-sm">This source cannot be issued in its current state.</p>}
        {source.issuable && <form onSubmit={issue} className="grid gap-2">
          {kind === "INVOICE" && <InitialTagFields target="INVOICE" />}
          {source.issued.length > 0 && <Field label="Replacement reason"><Input value={reason} required minLength={3} maxLength={300}
            onChange={(event) => setReason(event.target.value)} /></Field>}
          <Button className="justify-self-start" disabled={pending || loadingSource}>{pending ? "Issuing…" : source.issued.length ? "Issue replacement" : "Issue document"}</Button>
        </form>}
        {source.issued.length > 0 && <><h3 className="text-sm font-semibold">Issued copies</h3><IssuedLinks rows={source.issued} invoice={kind === "INVOICE"} /></>}
      </>}
      <Button variant="outline" size="sm" className="justify-self-start" disabled={pending} onClick={() => { refreshTemplates(); refresh(); }}>Refresh documents</Button>
    </Panel>
    {!!sources?.recent.length && <Panel title="Recent issued documents"><IssuedLinks rows={sources.recent} invoice={kind === "INVOICE"} /></Panel>}
  </div>
    <Panel title="Source preview">{source ? <Preview doc={source.document} template={template} />
      : <p className="text-muted-foreground text-sm">Choose a source to see its document preview.</p>}</Panel>
  </div>;
}

function Documents({ selection, issueFirst }: { selection: Selection; issueFirst: boolean }) {
  const { kind } = selection;
  const [view, setView] = useState<"templates" | "issue">(issueFirst ? "issue" : "templates");
  const [setup, setSetup] = useState<Setup>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    getDocumentSetupAction(kind).then((result) => {
      if (active) { setSetup(result.data ?? undefined); setError(result.error ?? ""); }
    }).catch(() => { if (active) { setSetup(undefined); setError("Documents could not be loaded. Refresh to try again."); } });
    return () => { active = false; };
  }, [kind, version]);

  if (error) return <p role="alert" className="text-destructive">{error}</p>;
  if (!setup) return <p role="status" className="text-muted-foreground">Loading document templates…</p>;
  return <>
    <nav aria-label="Document views" className="flex flex-wrap gap-2">
      <Button aria-pressed={view === "templates"} variant={view === "templates" ? "default" : "outline"} onClick={() => setView("templates")}>Templates</Button>
      {kind === "PACKING_SLIP" ? <Button asChild variant="outline"><Link href="/inventory/packing">Packing &amp; shipments</Link></Button>
        : <Button aria-pressed={view === "issue"} variant={view === "issue" ? "default" : "outline"} onClick={() => setView("issue")}>Issue &amp; print</Button>}
    </nav>
    {view === "templates" || kind === "PACKING_SLIP" ? <Editor kind={kind} setup={setup} refresh={refresh} />
      : <Issuer selection={selection} setup={setup} refreshTemplates={refresh} />}
  </>;
}

export default function DocumentsPage() {
  const { businessId } = useCurrentBusiness();
  const [selection, setSelection] = useState<Selection>();
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const kind = documentKind.safeParse(params.get("kind"));
    setSelection({ kind: kind.success ? kind.data : "INVOICE", warehouseId: params.get("warehouse") || undefined,
      sourceType: (params.get("sourceType") || undefined) as SourceType | undefined, sourceId: params.get("source") || undefined });
  }, []);
  return <main className="mx-auto grid w-full max-w-7xl gap-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-semibold">Documents</h1>
      <Button asChild variant="outline"><Link href="/bills">Billing</Link></Button></div>
    {businessId && selection ? <>
      <div className="max-w-xs"><Field label="Document type"><select className={select} value={selection.kind} onChange={(event) => {
        setSelection({ kind: documentKind.parse(event.target.value) });
      }}>{documentKind.options.map((kind) => <option key={kind} value={kind}>{documentLabels[kind]}</option>)}</select></Field></div>
      <Documents key={`${businessId}:${selection.kind}`} selection={selection} issueFirst={!!selection.sourceId} />
    </> : <p className="text-muted-foreground">{businessId ? "Loading documents…" : "Select a business in the sidebar."}</p>}
  </main>;
}
