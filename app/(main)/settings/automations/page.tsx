"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  getAutomationHistoryAction, getAutomationSamplesAction, getAutomationWorkspaceAction, previewAutomationAction,
  retryAutomationJobAction, saveAutomationRuleAction, setAutomationEnabledAction, setAutomationTimeZoneAction,
} from "@/actions/automations";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { actionNames, automationCodes, automationTriggers, triggerNames, type RuleAction, type RuleDefinition } from "@/lib/automation/contracts";
import { jobLabels } from "@/lib/webhooks/contracts";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

type Workspace = NonNullable<Awaited<ReturnType<typeof getAutomationWorkspaceAction>>["data"]>;
type Rule = Workspace["rules"][number];
type History = NonNullable<Awaited<ReturnType<typeof getAutomationHistoryAction>>["data"]>;
type Preview = NonNullable<Awaited<ReturnType<typeof previewAutomationAction>>["data"]>;
type Samples = NonNullable<Awaited<ReturnType<typeof getAutomationSamplesAction>>["data"]>;
const selectClass = "h-9 min-w-0 rounded-md border bg-background px-3 text-sm";
const text = (data: FormData, key: string) => String(data.get(key) ?? "").trim();
const status = (code: string) => automationCodes[code] ?? jobLabels[code] ?? code;
const clock = (date: Date, timeZone: string) => new Date(date).toLocaleString(undefined, { timeZone, timeZoneName: "short" });

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="grid gap-3">{children}</CardContent></Card>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1 text-sm font-medium">{label}{children}</label>;
}

function Feedback({ error, notice }: { error?: string; notice?: string }) {
  return error ? <p role="alert" className="text-sm text-destructive">{error}</p>
    : notice ? <p role="status" className="text-sm">{notice}</p> : null;
}

function useRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function run<T>(work: () => Promise<{ data: T | null; error: string | null }>, success: (value: T) => string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await work();
      if (response.data === null) setError(response.error ?? "The automation request failed.");
      else setNotice(success(response.data));
    } catch { setError("The automation request could not be confirmed. Refresh and try again."); }
    finally { setBusy(false); }
  }
  return { busy, error, notice, run };
}

function TimeZone({ businessId, value, refresh }: { businessId: string; value: string; refresh: () => void }) {
  const request = useRequest();
  return <Panel title="Business timezone">
    <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      const timeZone = text(new FormData(event.currentTarget), "timeZone");
      void request.run(() => setAutomationTimeZoneAction({ businessId, timeZone }), (data) => {
        refresh();
        return "Business timezone saved as " + data.timeZone;
      });
    }}>
      <Field label="IANA timezone"><Input key={value} name="timeZone" defaultValue={value} required maxLength={100} /></Field>
      <Button disabled={request.busy} variant="outline">Save timezone</Button>
    </form>
    <Feedback {...request} />
  </Panel>;
}

function RuleEditor({ businessId, workspace, rule, saved }: {
  businessId: string; workspace: Workspace; rule?: Rule; saved: (id: string) => void;
}) {
  const initial = rule?.definition;
  const [type, setType] = useState<RuleDefinition["trigger"]>(initial?.trigger ?? "inventory.decreased");
  const [warehouseId, setWarehouseId] = useState(initial?.warehouseId ?? "");
  const [samples, setSamples] = useState<Samples>();
  const [sampleError, setSampleError] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [requestId, setRequestId] = useState("");
  const request = useRequest();
  const stock = type === "inventory.decreased";
  const scheduled = type === "invoice.overdue";
  const has = (kind: RuleAction["kind"]) => initial?.actions.some((action) => action.kind === kind);
  const email = workspace.email ?? initial?.actions.find((action) => action.kind === "email")?.recipient;
  const initialSubscription = initial?.actions.find((action) => action.kind === "webhook")?.subscriptionId;
  const availableWebhooks = workspace.webhooks.filter((entry) => entry.warehouseId === warehouseId);

  useEffect(() => {
    if (!warehouseId || type === "invoice.overdue") return;
    let active = true;
    void getAutomationSamplesAction({ businessId, warehouseId, trigger: type }).then((response) => {
      if (active) { setSamples(response.data ?? []); setSampleError(response.error ?? ""); }
    }).catch(() => { if (active) setSampleError("Recorded events could not be loaded."); });
    return () => { active = false; };
  }, [businessId, warehouseId, type]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const actions: RuleAction[] = [];
    if (values.has("notify")) actions.push({ kind: "notify" });
    if (values.has("email") && email) actions.push({ kind: "email", recipient: email });
    if (text(values, "webhook")) actions.push({ kind: "webhook", subscriptionId: text(values, "webhook") });
    if (values.has("review")) actions.push({ kind: "review" });
    if (values.has("lateFee")) actions.push({ kind: "lateFee" });
    const definition: RuleDefinition = {
      name: text(values, "name"), warehouseId, trigger: type, delayMinutes: Number(text(values, "delay")), actions,
      ...(stock ? { availableAtMost: Number(text(values, "threshold")), productId: text(values, "product") || undefined }
        : { customerId: text(values, "customer") || undefined }),
      ...(scheduled ? { daysOverdue: Number(text(values, "days")), minimumBalance: text(values, "balance") || undefined,
        schedule: { time: text(values, "time"), weekdays: values.has("weekdays") } }
        : { orderId: text(values, "order") || undefined }),
    };
    if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "preview") {
      setPreview(undefined);
      void request.run(() => previewAutomationAction({ businessId, definition, eventId: text(values, "event") || undefined }),
        (data) => { setPreview(data); return "Dry run completed without running actions."; });
      return;
    }
    const id = rule?.id ?? (requestId || crypto.randomUUID());
    if (!rule && !requestId) setRequestId(id);
    void request.run(() => saveAutomationRuleAction({ businessId, ruleId: id, expectedVersion: rule?.currentVersion ?? 0, definition }),
      ({ id, version }) => { saved(id); return "Saved draft version " + version; });
  }

  return <Panel title={rule ? "Edit rule" : "New automation rule"}>
    {rule?.state === "ENABLED" && <p className="text-sm text-muted-foreground">Saving replaces the enabled version and cancels its pending work. Enable the new draft when it is ready.</p>}
    <form onSubmit={submit} className="grid gap-4" onChange={() => setPreview(undefined)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Rule name"><Input name="name" defaultValue={initial?.name} maxLength={80} required /></Field>
        <Field label="Warehouse"><select className={selectClass} value={warehouseId} required onChange={(event) => {
          setSamples(undefined); setSampleError(""); setWarehouseId(event.target.value);
        }}><option value="">Choose warehouse</option>
          {workspace.warehouses.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
        <Field label="Trigger"><select className={selectClass} value={type} onChange={(event) => {
          setSamples(undefined); setSampleError(""); setType(event.target.value as RuleDefinition["trigger"]);
        }}>{triggerNames.map((trigger) => <option key={trigger} value={trigger}>{automationTriggers[trigger]}</option>)}</select></Field>
        <Field label="Action delay in minutes"><Input name="delay" type="number" min={0} max={1440} defaultValue={initial?.delayMinutes ?? 0} required /></Field>
      </div>
      <fieldset className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium">Conditions</legend>
        {stock ? <>
          <Field label="Available stock at or below"><Input name="threshold" type="number" min={0} max={1000000} defaultValue={initial?.availableAtMost ?? 3} required /></Field>
          <Field label="Product"><select className={selectClass} name="product" defaultValue={initial?.productId}>
            <option value="">Any tracked product</option>
            {workspace.products.map((row) => <option key={row.id} value={row.id}>{row.name} ({row.sku})</option>)}</select></Field>
        </> : <Field label="Customer"><select className={selectClass} name="customer" defaultValue={initial?.customerId}>
          <option value="">Any customer</option>
          {workspace.customers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>}
        {scheduled && <>
          <Field label="Days overdue"><Input name="days" type="number" min={1} max={365} defaultValue={initial?.daysOverdue ?? 1} required /></Field>
          <Field label="Minimum outstanding balance"><Input name="balance" inputMode="decimal" defaultValue={initial?.minimumBalance} /></Field>
          <Field label={"Run at (" + workspace.timeZone + ")"}><Input type="time" name="time" defaultValue={initial?.schedule?.time ?? "09:00"} required /></Field>
          <label className="flex items-center gap-2 self-end text-sm"><input name="weekdays" type="checkbox" defaultChecked={initial?.schedule?.weekdays} />Weekdays only</label>
        </>}
        {!stock && !scheduled && <Field label="Exact fulfillment order ID"><Input name="order" defaultValue={initial?.orderId} maxLength={160} /></Field>}
      </fieldset>
      <fieldset className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium">Actions</legend>
        <label className="flex items-center gap-2 text-sm"><input name="notify" type="checkbox" defaultChecked={has("notify") ?? true} />{actionNames.notify}</label>
        {email ? <label className="flex items-center gap-2 break-all text-sm">
          <input name="email" type="checkbox" defaultChecked={has("email")} />Email {email}
        </label> : <p className="text-sm text-muted-foreground">Email requires a verified local test account.</p>}
        {scheduled && <label className="flex items-center gap-2 text-sm"><input name="review" type="checkbox" defaultChecked={has("review")} />{actionNames.review}</label>}
        {scheduled && <label className="flex items-center gap-2 text-sm"><input name="lateFee" type="checkbox" defaultChecked={has("lateFee")} />{actionNames.lateFee}</label>}
        <Field label="Sandbox webhook subscription"><select className={selectClass} name="webhook" key={warehouseId} defaultValue={initialSubscription}>
          <option value="">No webhook</option>
          {availableWebhooks.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          {initialSubscription && !availableWebhooks.some(({ id }) => id === initialSubscription) &&
            <option value={initialSubscription}>Saved subscription unavailable</option>}
        </select></Field>
      </fieldset>
      {!scheduled && warehouseId && <Field label="Preview event"><select className={selectClass} name="event" key={warehouseId + type}>
        <option value="">{stock ? "Sample low-stock event" : "Choose a recorded event"}</option>
        {samples?.map((event) => <option key={event.id} value={event.id}>{clock(event.occurredAt, workspace.timeZone)} · {event.entityId}</option>)}
      </select></Field>}
      {!scheduled && warehouseId && !samples && !sampleError && <p role="status" className="text-sm">Loading recorded events…</p>}
      {!scheduled && warehouseId && !stock && samples?.length === 0 && <p className="text-sm">No recorded events for this trigger and warehouse.</p>}
      {sampleError && <Feedback error={sampleError} />}
      <div className="flex flex-wrap gap-2">
        <Button value="save" disabled={request.busy}>Save draft</Button>
        <Button value="preview" variant="outline" disabled={request.busy}>Dry run</Button>
      </div>
    </form>
    <Feedback {...request} />
    {preview && <section className="grid gap-2 rounded-md border p-3 text-sm">
      <p className="font-medium">{preview.source} · {preview.count} matching {preview.count === 1 ? "record" : "records"}</p>
      {preview.nextRunAt && <p>Next occurrence {clock(preview.nextRunAt, preview.timeZone)} · Preview as of {preview.date}</p>}
      {preview.count > 0 && <>
        <p>{preview.actions.map((action) => actionNames[action]).join(" · ")}</p>
        <ul className="list-inside list-disc">{preview.targets.map((target) => <li key={target.id} className="break-words">{target.reference} · {target.detail}</li>)}</ul>
        {preview.count > preview.targets.length && <p>Showing the first {preview.targets.length} records.</p>}
      </>}
    </section>}
  </Panel>;
}

function RunHistory({ businessId, rule, timeZone, revision }: { businessId: string; rule: Rule; timeZone: string; revision: number }) {
  const [history, setHistory] = useState<History>();
  const [error, setError] = useState("");
  const [before, setBefore] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const request = useRequest();
  const { id: ruleId, currentVersion: expectedVersion } = rule;
  useEffect(() => {
    let active = true;
    void getAutomationHistoryAction({ businessId, ruleId, before }).then((response) => {
      if (active) { setHistory(response.data ?? undefined); setError(response.error ?? ""); }
    }).catch(() => { if (active) setError("Execution history could not be loaded."); });
    return () => { active = false; };
  }, [businessId, ruleId, expectedVersion, before, refresh, revision]);
  return <Panel title="Execution history">
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={() => setRefresh((value) => value + 1)}>Refresh history</Button>
      {before && <Button size="sm" variant="outline" onClick={() => setBefore(undefined)}>Latest jobs</Button>}
      {history?.next && <Button size="sm" variant="outline" onClick={() => setBefore(history.next!)}>Older jobs</Button>}
    </div>
    <Feedback error={error || request.error} notice={request.notice} />
    {!history && !error && <p role="status" className="text-sm">Loading execution history…</p>}
    {history && <>
      <details className="text-sm"><summary>Saved rule versions</summary>
        {history.versions.map((row) => <p key={row.id}>Version {row.version} · {row.definition.name} · {automationTriggers[row.definition.trigger]} · {clock(row.createdAt, timeZone)}</p>)}
      </details>
      {history.jobs.length === 0 && <p className="text-sm">No jobs recorded yet.</p>}
      <ul className="divide-y">{history.jobs.map((job) => {
        const payload = job.event.payload as { action?: RuleAction["kind"]; originId?: string; localDate?: string; reference?: string } | null;
        const retryable = job.status === "FAILED" && job.version === expectedVersion && rule.state === "ENABLED" && job.cycle < 4 &&
          !["RULE_INACTIVE", "INVALID_RULE", "LOOP_BLOCKED", "TOO_MANY_INVOICES"].includes(job.resultCode ?? "");
        return <li key={job.id} className="grid gap-1 py-2 text-sm">
          <p className="font-medium">{payload?.action ? actionNames[payload.action] : "Evaluate rule"} · Version {job.version} · {job.resultCode === "RULE_INACTIVE" ? "Cancelled" : status(job.status)}</p>
          {job.resultCode && <p>{status(job.resultCode)}</p>}
          {job.status === "READY" && <p>Scheduled for {clock(job.nextRunAt, timeZone)}</p>}
          <p className="break-all text-muted-foreground">{payload?.localDate ? "Occurrence " + payload.localDate + " · " : ""}Event {payload?.originId ?? job.event.id} · Target {payload?.reference ?? job.event.entityId}</p>
          <details><summary>Attempts ({job.attempts.length})</summary>
            <ul className="list-inside list-disc">{job.attempts.map((attempt) => <li key={attempt.id}>
              {clock(attempt.startedAt, timeZone)} · Cycle {attempt.cycle} · {status(attempt.status)}
              {attempt.code ? " · " + status(attempt.code) : ""}{attempt.httpStatus ? " · HTTP " + attempt.httpStatus : ""}
            </li>)}</ul>
          </details>
          {retryable && <div><Button size="sm" variant="outline" disabled={request.busy} onClick={() => void request.run(
            () => retryAutomationJobAction({ businessId, ruleId, expectedVersion, jobId: job.id }),
            () => { setRefresh((value) => value + 1); return "Job requeued with its existing identity."; },
          )}>Retry job</Button></div>}
        </li>;
      })}</ul>
    </>}
  </Panel>;
}

function AutomationWorkspace({ businessId }: { businessId: string }) {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [error, setError] = useState("");
  const [selectedId, setSelected] = useState("");
  const [revision, setRevision] = useState(0);
  const request = useRequest();
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const rule = workspace?.rules.find(({ id }) => id === selectedId);
  useEffect(() => {
    let active = true;
    void getAutomationWorkspaceAction({ businessId }).then((response) => {
      if (active) { setWorkspace(response.data ?? undefined); setError(response.error ?? ""); }
    }).catch(() => { if (active) setError("Automations could not be loaded."); });
    return () => { active = false; };
  }, [businessId, revision]);
  return <main className="mx-auto grid max-w-5xl gap-4 p-4 sm:p-6">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-semibold">Automations</h1>
      <Button variant="outline" asChild><Link href="/settings">Business Settings</Link></Button>
    </header>
    <Feedback error={error} />
    {!workspace && !error && <p role="status" className="text-sm">Loading automation rules…</p>}
    {workspace && <>
      <TimeZone businessId={businessId} value={workspace.timeZone} refresh={refresh} />
      <Panel title="Rules">
        <Field label="Automation rule"><select className={selectClass} value={selectedId} onChange={(event) => setSelected(event.target.value)}>
          <option value="">New rule</option>
          {workspace.rules.map((entry) => <option key={entry.id} value={entry.id}>{entry.name} · {entry.state}</option>)}
        </select></Field>
        {workspace.rules.length === 0 && <p className="text-sm">No rules saved.</p>}
        {rule && <>
          <p className="text-sm">Version {rule.currentVersion} · {rule.state}{rule.nextRunAt ? " · Next run " + clock(rule.nextRunAt, workspace.timeZone) : ""}</p>
          <div><Button disabled={request.busy} variant={rule.state === "ENABLED" ? "outline" : "default"} onClick={() => void request.run(
            () => setAutomationEnabledAction({ businessId, ruleId: rule.id, expectedVersion: rule.currentVersion, enabled: rule.state !== "ENABLED" }),
            ({ state }) => { refresh(); return state === "ENABLED" ? "Rule enabled." : "Rule disabled. Pending jobs were cancelled."; },
          )}>{rule.state === "ENABLED" ? "Disable rule" : "Enable rule"}</Button></div>
          <Feedback {...request} />
        </>}
      </Panel>
      <RuleEditor key={rule ? rule.id + ":" + rule.currentVersion + ":" + rule.state : "new"} businessId={businessId}
        workspace={workspace} rule={rule} saved={(id) => { setSelected(id); refresh(); }} />
      {rule && <RunHistory key={rule.id} businessId={businessId} rule={rule} timeZone={workspace.timeZone} revision={revision} />}
    </>}
  </main>;
}

export default function AutomationsPage() {
  const { businessId } = useCurrentBusiness();
  return businessId ? <AutomationWorkspace key={businessId} businessId={businessId} />
    : <main className="p-6"><h1 className="text-2xl font-semibold">Automations</h1><p>Select a business to continue.</p></main>;
}
