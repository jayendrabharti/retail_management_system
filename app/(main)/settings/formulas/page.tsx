"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  changeFinanceFormulaAction, getFinanceFormulaAction, getFormulaWorkspaceAction, saveFinanceFormulaAction, testFinanceFormulaAction,
} from "@/actions/formulas";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formulaExamples, formulaLabels, purposes, type FormulaPurpose } from "@/lib/formulas/contracts";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

type Workspace = NonNullable<Awaited<ReturnType<typeof getFormulaWorkspaceAction>>["data"]>;
type History = NonNullable<Awaited<ReturnType<typeof getFinanceFormulaAction>>["data"]>;
type Result = NonNullable<Awaited<ReturnType<typeof testFinanceFormulaAction>>["data"]>;
type FormulaScope = { businessId: string; warehouseId: string; purpose: FormulaPurpose };
const selectClass = "h-9 min-w-0 rounded-md border bg-background px-3 text-sm";
const text = (data: FormData, key: string) => String(data.get(key) ?? "").trim();

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="grid gap-3">{children}</CardContent></Card>;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1 text-sm font-medium">{label}{children}</label>;
}
function Feedback({ error, notice }: { error?: string; notice?: string }) {
  return error ? <p role="alert" className="text-sm text-destructive">{error}</p> : notice ? <p role="status" className="text-sm">{notice}</p> : null;
}
function useRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function run<T>(work: () => Promise<{ data: T | null; error: string | null }>, success: (data: T) => string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await work();
      if (response.data === null) setError(response.error ?? "The request failed.");
      else setNotice(success(response.data));
    } catch { setError("The request could not be confirmed. Refresh before retrying."); }
    finally { setBusy(false); }
  }
  return { busy, error, notice, run };
}

function Editor({ scope, workspace, history, refresh }: {
  scope: FormulaScope; workspace: Workspace; history: History; refresh: () => void;
}) {
  const initial = history.versions[0]?.definition;
  const [name, setName] = useState(initial?.name ?? "");
  const [expression, setExpression] = useState(initial?.expression ?? "");
  const [preview, setPreview] = useState<Result>();
  const [attempt, setAttempt] = useState<{ fingerprint: string; id: string }>();
  const request = useRequest();
  const fee = scope.purpose === "OVERDUE_FEE";
  const latest = history.formula?.latestVersion ?? 0;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const definition = { name, expression, customerId: text(data, "customer") || undefined,
      ...(fee ? { feeLimit: text(data, "limit") } : {}) };
    if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "test") {
      setPreview(undefined);
      const values = fee
        ? { balance: text(data, "balance"), daysOverdue: Number(text(data, "days")), alreadyCharged: data.has("charged") }
        : { subtotal: text(data, "subtotal"), quantity: Number(text(data, "quantity")), eligible: data.has("eligible") };
      void request.run(() => testFinanceFormulaAction({ ...scope, definition, values }),
        (result) => { setPreview(result); return "Test completed without posting."; });
      return;
    }
    const fingerprint = JSON.stringify(definition);
    const requestId = attempt?.fingerprint === fingerprint ? attempt.id : crypto.randomUUID();
    setAttempt({ fingerprint, id: requestId });
    void request.run(() => saveFinanceFormulaAction({ ...scope, expectedLatest: latest, requestId, definition }),
      ({ version }) => { refresh(); return "Draft version " + version + " saved."; });
  }

  return <Panel title="Formula editor">
    <form className="grid gap-4" onSubmit={submit} onChange={() => setPreview(undefined)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Formula name"><Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} /></Field>
        <Field label="Eligible customer"><select name="customer" className={selectClass} defaultValue={initial?.customerId ?? ""}>
          <option value="">All customers in this warehouse</option>
          {workspace.customers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          {initial?.customerId && !workspace.customers.some(({ id }) => id === initial.customerId) &&
            <option value={initial.customerId}>Previously selected customer is inactive</option>}
        </select></Field>
        {fee && <Field label={"Maximum fee (" + workspace.currency + ")"}><Input name="limit" defaultValue={initial?.feeLimit ?? "25.00"} inputMode="decimal" required /></Field>}
      </div>
      <Field label="JSON expression"><Textarea className="font-mono" rows={4} value={expression}
        onChange={(event) => setExpression(event.target.value)} required maxLength={4096} spellCheck={false} /></Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" variant="outline" onClick={() => {
          setExpression(formulaExamples[scope.purpose]); if (!name) setName(formulaLabels[scope.purpose]); setPreview(undefined);
        }}>Load example</Button>
        <p className="text-sm text-muted-foreground">{fee ? "Inputs: balance, daysOverdue, overdue, alreadyCharged."
          : "Inputs: subtotal, quantity, eligible."} Quote decimal constants.</p>
      </div>
      <fieldset className="grid items-end gap-3 rounded-md border p-3 sm:grid-cols-3">
        <legend className="px-1 text-sm font-medium">Test inputs</legend>
        {fee ? <>
          <Field label="Unpaid principal"><Input name="balance" defaultValue="1000.00" inputMode="decimal" /></Field>
          <Field label="Days overdue"><Input name="days" type="number" min={0} step={1} max={1000000} defaultValue={15} /></Field>
          <label className="flex min-h-9 items-center gap-2 text-sm"><input name="charged" type="checkbox" />Already charged this period</label>
        </> : <>
          <Field label="Line subtotal"><Input name="subtotal" defaultValue="1000.00" inputMode="decimal" /></Field>
          <Field label="Quantity"><Input name="quantity" type="number" min={1} step={1} max={1000000} defaultValue={1} /></Field>
          <label className="flex min-h-9 items-center gap-2 text-sm"><input name="eligible" type="checkbox" defaultChecked />Eligible line</label>
        </>}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button value="test" disabled={request.busy} variant="outline">Test formula</Button>
        <Button value="save" disabled={request.busy}>Save draft</Button>
      </div>
    </form>
    <Feedback {...request} />
    {preview && <section className="grid gap-2 rounded-md border p-3 text-sm">
      <p className="font-medium">Calculated amount {workspace.currency} {preview.amount}</p>
      {preview.reason ? <p>{preview.reason}</p> : <p>Before rounding {preview.raw} · Half-up to two decimal places</p>}
      <details><summary>Calculation details</summary>
        <pre className="overflow-auto whitespace-pre-wrap">{JSON.stringify(preview.inputs, null, 2)}</pre>
        <ul className="list-inside list-disc break-all">{preview.steps.map((step, index) => <li key={index}>{step}</li>)}</ul>
      </details>
    </section>}
  </Panel>;
}

function HistoryPanel({ scope, history, workspace, refresh }: {
  scope: FormulaScope; history: History; workspace: Workspace; refresh: () => void;
}) {
  const request = useRequest();
  const active = history.formula?.activeVersion ?? null;
  const latest = history.formula?.latestVersion ?? 0;
  function change(action: "publish" | "revert" | "deactivate", targetVersion?: number) {
    void request.run(() => changeFinanceFormulaAction({
      ...scope, expectedLatest: latest, expectedActive: active, action, targetVersion,
    }), ({ activeVersion }) => { refresh(); return activeVersion ? "Version " + activeVersion + " is active." : "Formula deactivated."; });
  }
  return <>
    <Panel title="Version history">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{active ? "Active version " + active : "Inactive"}</p>
        {active && <Button size="sm" variant="outline" disabled={request.busy} onClick={() => change("deactivate")}>Deactivate formula</Button>}
      </div>
      <Feedback {...request} />
      {history.versions.length === 0 && <p className="text-sm">No versions saved.</p>}
      <ul className="divide-y">
        {history.versions.map((version) => <li key={version.id} className="grid gap-1 py-2 text-sm">
          <p>Version {version.version} · {version.definition.name} · {version.publishedAt ? "Published" : "Draft"}</p>
          <details><summary>Saved expression</summary>
            {version.definition.feeLimit && <p>Maximum fee {workspace.currency} {version.definition.feeLimit}</p>}
            {version.definition.customerId && <p>Customer {workspace.customers.find(({ id }) => id === version.definition.customerId)?.name ?? version.definition.customerId}</p>}
            <pre className="whitespace-pre-wrap break-all">{version.definition.expression}</pre>
          </details>
          {version.version !== active && <div className="flex flex-wrap gap-2">
            {!version.publishedAt && version.version === latest && <Button size="sm" disabled={request.busy}
              onClick={() => change("publish", version.version)}>Publish version {version.version}</Button>}
            {version.publishedAt && <Button size="sm" variant="outline" disabled={request.busy}
              onClick={() => change("revert", version.version)}>Revert to version {version.version}</Button>}
          </div>}
        </li>)}
      </ul>
      {history.changes.length > 0 && <details className="text-sm"><summary>Publication activity</summary>
        {history.changes.map((change) => {
          const state = change.newData as { activeVersion?: number | null } | null;
          return <p key={change.id}>{change.action} · {state?.activeVersion ? "Version " + state.activeVersion : "Inactive"} · {new Date(change.createdAt).toLocaleString()}</p>;
        })}
      </details>}
    </Panel>
    <Panel title="Recent applied calculations">
      {history.applications.length === 0 && <p className="text-sm">No posted calculations for this warehouse and formula.</p>}
      <ul className="divide-y">{history.applications.map((row) => <li key={row.id} className="grid gap-1 py-2 text-sm">
        <p className="break-all">Sale #{row.sale.saleNumber} · Version {row.version.version} · {workspace.currency} {row.amount}
          {row.period ? " · Period " + row.period + " · Fee paid " + row.paidAmount : ""}</p>
        <details><summary>Inputs and source</summary>
          <p>{row.source} · {new Date(row.createdAt).toLocaleString()}</p>
          <pre className="whitespace-pre-wrap break-all">{JSON.stringify(row.inputs, null, 2)}</pre>
        </details>
      </li>)}</ul>
    </Panel>
  </>;
}

function FormulaSelection({ workspace, scope }: { workspace: Workspace; scope: FormulaScope }) {
  const [history, setHistory] = useState<History>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const { businessId, warehouseId, purpose } = scope;
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => {
    let active = true;
    void getFinanceFormulaAction({ businessId, warehouseId, purpose }).then((response) => {
      if (active) { setHistory(response.data ?? undefined); setError(response.error ?? ""); }
    }).catch(() => { if (active) setError("The formula history could not be loaded."); });
    return () => { active = false; };
  }, [businessId, warehouseId, purpose, revision]);
  return <>
    <Feedback error={error} />
    {!history && !error && <p role="status" className="text-sm">Loading formula versions…</p>}
    {history && <>
      <Editor key={history.formula?.latestVersion ?? 0} scope={scope} workspace={workspace} history={history} refresh={refresh} />
      <HistoryPanel scope={scope} workspace={workspace} history={history} refresh={refresh} />
    </>}
  </>;
}

function FormulaWorkspace({ businessId }: { businessId: string }) {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [error, setError] = useState("");
  const [warehouseId, setWarehouse] = useState("");
  const [purpose, setPurpose] = useState<FormulaPurpose>("DISCOUNT");
  useEffect(() => {
    let active = true;
    void getFormulaWorkspaceAction({ businessId }).then((response) => {
      if (active) { setWorkspace(response.data ?? undefined); setError(response.error ?? ""); }
    }).catch(() => { if (active) setError("Finance formulas could not be loaded."); });
    return () => { active = false; };
  }, [businessId]);
  return <main className="mx-auto grid max-w-5xl gap-4 p-4 sm:p-6">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-semibold">Finance formulas</h1>
      <Button variant="outline" asChild><Link href="/settings">Business Settings</Link></Button>
    </header>
    <Feedback error={error} />
    {!workspace && !error && <p role="status" className="text-sm">Loading finance formulas…</p>}
    {workspace && <>
      <Panel title="Formula scope">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Warehouse"><select className={selectClass} value={warehouseId} onChange={(event) => setWarehouse(event.target.value)}>
            <option value="">Choose warehouse</option>
            {workspace.warehouses.map((row) => <option key={row.id} value={row.id}>{row.name} ({row.code})</option>)}
          </select></Field>
          <Field label="Calculation type"><select className={selectClass} value={purpose} onChange={(event) => setPurpose(event.target.value as FormulaPurpose)}>
            {purposes.map((key) => <option key={key} value={key}>{formulaLabels[key]}</option>)}
          </select></Field>
        </div>
        <p className="text-sm text-muted-foreground">{purpose === "DISCOUNT"
          ? "New manual sale lines use the active formula when no explicit or nonzero catalog discount applies."
          : "Publishing makes the fee available for explicit approval in Billing. Enable a separate automation rule to post it on a schedule."}</p>
      </Panel>
      {warehouseId && <FormulaSelection key={warehouseId + ":" + purpose} workspace={workspace} scope={{ businessId, warehouseId, purpose }} />}
    </>}
  </main>;
}

export default function FinanceFormulasPage() {
  const { businessId } = useCurrentBusiness();
  return businessId ? <FormulaWorkspace key={businessId} businessId={businessId} />
    : <main className="p-6"><h1 className="text-2xl font-semibold">Finance formulas</h1><p>Select a business to continue.</p></main>;
}
