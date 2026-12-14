"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  getWebhookHistoryAction, getWebhooksAction, replayWebhookAction, saveWebhookAction,
  scheduleWebhookTestAction, setWebhookPausedAction,
} from "@/actions/webhooks";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { jobLabels, webhookDelayLimit, webhookEventNames, webhookEvents } from "@/lib/webhooks/contracts";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

type View = NonNullable<Awaited<ReturnType<typeof getWebhooksAction>>["data"]>;
type Subscription = View["subscriptions"][number];
type History = NonNullable<Awaited<ReturnType<typeof getWebhookHistoryAction>>["data"]>;
type Feedback = { text: string; error?: boolean };

const date = (value: Date) => new Date(value).toLocaleString();
const describe = (value: string) => jobLabels[value] ?? value;
const menuClass = "w-full rounded-md border border-input bg-background p-2 text-sm";

function Message({ feedback }: { feedback?: Feedback }) {
  return feedback ? <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-destructive text-sm" : "text-sm"}>{feedback.text}</p> : null;
}

function SubscriptionForm({ businessId, view, row, done }: {
  businessId: string; view: View; row?: Subscription; done: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const createRequest = useRef<string>(undefined);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = new FormData(form);
    setBusy(true);
    setFeedback(undefined);
    if (!row) createRequest.current ??= crypto.randomUUID();
    try {
      const result = await saveWebhookAction({
        businessId, subscriptionId: row?.id, requestId: createRequest.current,
        name: String(input.get("name")), destination: String(input.get("destination")),
        warehouseId: row?.warehouseId ?? String(input.get("warehouseId")), orderId: String(input.get("orderId") ?? ""),
        eventTypes: webhookEventNames.filter((type) => input.getAll("types").includes(type)),
        delaySeconds: Number(input.get("delay")), alert: input.has("alert"), secret: String(input.get("secret") ?? ""),
      });
      if (result.data) {
        createRequest.current = undefined;
        form.reset();
        done();
      }
      setFeedback(result.error ? { text: result.error, error: true } : { text: row ? "Subscription saved." : "Subscription created." });
    } catch { setFeedback({ text: "The subscription request could not be completed.", error: true }); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} className="grid gap-3">
    <div className="grid gap-3 md:grid-cols-2">
      <label className="grid gap-1 text-sm">Name<Input name="name" defaultValue={row?.name} required maxLength={80} /></label>
      <label className="grid gap-1 text-sm">Destination URL<Input name="destination" defaultValue={row?.destination} type="url" required placeholder="https://receiver.your-domain.com/webhook" /></label>
      <label className="grid gap-1 text-sm">Warehouse<select name="warehouseId" className={menuClass} disabled={!!row} defaultValue={row?.warehouseId} required>
        <option value="">Select a warehouse</option>
        {view.warehouses.map((warehouse) => <option value={warehouse.id} key={warehouse.id}>{warehouse.name} ({warehouse.code})</option>)}
      </select></label>
      <label className="grid gap-1 text-sm">Exact order ID (optional)<Input name="orderId" defaultValue={row?.orderIdFilter ?? ""} maxLength={120} /></label>
      <label className="grid gap-1 text-sm">Delay (seconds)<Input name="delay" type="number" min={0} max={webhookDelayLimit} defaultValue={row?.delaySeconds ?? 0} required /></label>
      {(!row || row.queue.paused) && <label className="grid gap-1 text-sm">{row ? "New signing secret (optional)" : "Signing secret"}
        <Input name="secret" type="password" autoComplete="new-password" minLength={43} maxLength={128} required={!row} />
      </label>}
    </div>
    <fieldset className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
      <legend className="mb-2 font-medium">Events</legend>
      {webhookEventNames.map((type) => <label key={type}><input name="types" type="checkbox" value={type} defaultChecked={row?.eventTypes.includes(type)} /> {webhookEvents[type]}</label>)}
    </fieldset>
    {view.alertEmail
      ? <label className="text-sm"><input type="checkbox" name="alert" defaultChecked={row?.alertEmail === view.alertEmail} /> Email final failures to {view.alertEmail}</label>
      : <p className="text-sm text-muted-foreground">Failure email requires a verified local test address and local SMTP.</p>}
    <div><Button type="submit" disabled={busy || !view.warehouses.length}>{busy ? "Saving…" : row ? "Save subscription" : "Create subscription"}</Button></div>
    <Message feedback={feedback} />
  </form>;
}

function DeliveryHistory({ businessId, row, refreshKey }: {
  businessId: string; row: Subscription; refreshKey: number;
}) {
  const [before, setBefore] = useState<string>();
  const [history, setHistory] = useState<History>();
  const [feedback, setFeedback] = useState<Feedback>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    getWebhookHistoryAction({ businessId, subscriptionId: row.id, before }).then((result) => {
      if (!active) return;
      setHistory(result.data ?? undefined);
      if (result.error) setFeedback({ text: result.error, error: true });
      setLoading(false);
    }).catch(() => {
      if (!active) return;
      setFeedback({ text: "Delivery history could not be loaded.", error: true });
      setLoading(false);
    });
    return () => { active = false; };
  }, [businessId, row.id, before, revision, refreshKey]);

  async function replay(deliveryId: string, cycle: number) {
    setBusy(deliveryId);
    try {
      const result = await replayWebhookAction({ businessId, subscriptionId: row.id, deliveryId, cycle });
      setFeedback(result.error ? { text: result.error, error: true } : {
        text: result.data?.queued ? "Replay scheduled with the original event ID." : "This delivery has already been scheduled.",
      });
      setRevision((n) => n + 1);
    } catch { setFeedback({ text: "Replay could not be scheduled.", error: true }); }
    finally { setBusy(undefined); }
  }
  return <section className="grid gap-3 border-t pt-4" aria-label="Delivery history">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Delivery history</h3>
      <Button size="sm" variant="outline" onClick={() => { setLoading(true); setRevision((n) => n + 1); }}>Refresh history</Button>
    </div>
    <Message feedback={feedback} />
    {loading ? <p role="status" className="text-sm">Loading history…</p> : history?.rows.length === 0 ? <p className="text-sm text-muted-foreground">No deliveries scheduled.</p> : null}
    {history?.rows.map((job) => <div key={job.id} className="grid gap-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{job.kind === "WEBHOOK_FAILURE_EMAIL" ? "Failure email" : job.event.type} · {describe(job.status)}</strong>
        {job.kind === "WEBHOOK_DELIVERY" && ["FAILED", "SUCCEEDED"].includes(job.status) &&
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => replay(job.id, job.cycle)}>Replay delivery</Button>}
      </div>
      <p className="break-all text-muted-foreground">Event {job.event.id} · {date(job.event.occurredAt)}</p>
      {job.status === "READY" && <p>{row.queue.paused ? "Held until resumed" : `Next run ${date(job.nextRunAt)}`}</p>}
      {job.resultCode && <p>{describe(job.resultCode)}</p>}
      <details><summary className="cursor-pointer">Attempts ({job.attempts.length}{job.attempts.length === 20 ? " shown" : ""})</summary>
        {job.attempts.length ? <ul className="mt-2 space-y-1">
          {job.attempts.map((attempt) => <li key={attempt.id}>
            {date(attempt.startedAt)} · Run {attempt.cycle} · {describe(attempt.status)}
            {attempt.code && ` · ${describe(attempt.code)}`}
            {attempt.httpStatus && ` · HTTP ${attempt.httpStatus}`}
          </li>)}
        </ul> : <p className="mt-2">Waiting for the worker.</p>}
      </details>
    </div>)}
    {(before || history?.next) && <div className="flex gap-2">
      {before && <Button size="sm" variant="outline" onClick={() => setBefore(undefined)}>Latest deliveries</Button>}
      {history?.next && <Button size="sm" variant="outline" onClick={() => setBefore(history.next)}>Older deliveries</Button>}
    </div>}
  </section>;
}

function SubscriptionCard({ businessId, row, view, refresh }: {
  businessId: string; row: Subscription; view: View; refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [historyKey, setHistoryKey] = useState(0);
  const [feedback, setFeedback] = useState<Feedback>();
  const testRequest = useRef<string>(undefined);
  async function pause() {
    setBusy(true);
    try {
      const result = await setWebhookPausedAction({ businessId, subscriptionId: row.id, paused: !row.queue.paused });
      setFeedback(result.error ? { text: result.error, error: true } : { text: result.data?.paused ? "Subscription paused." : "Subscription resumed." });
      if (result.data) refresh();
    } catch { setFeedback({ text: "The status change could not be completed.", error: true }); }
    finally { setBusy(false); }
  }

  async function test(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const delaySeconds = Number(new FormData(event.currentTarget).get("delay"));
    testRequest.current ??= crypto.randomUUID();
    try {
      const result = await scheduleWebhookTestAction({
        businessId, subscriptionId: row.id, delaySeconds, requestId: testRequest.current,
      });
      setFeedback(result.error ? { text: result.error, error: true } : { text: "Test delivery scheduled." });
      if (result.data) {
        testRequest.current = undefined;
        setShowHistory(true);
        setHistoryKey((n) => n + 1);
      }
    } catch { setFeedback({ text: "The test request could not be completed.", error: true }); }
    finally { setBusy(false); }
  }
  return <Card>
    <CardHeader><CardTitle>{row.name} · {row.queue.paused ? "Paused" : "Active"}</CardTitle></CardHeader>
    <CardContent className="grid gap-3">
      <p className="break-all text-sm">{row.destination}</p>
      <p className="text-sm text-muted-foreground">{view.warehouses.find((warehouse) => warehouse.id === row.warehouseId)?.name} · {row.eventTypes.join(", ")} · {row.delaySeconds}s delay
        {row.orderIdFilter && ` · Order ${row.orderIdFilter}`}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={pause}>{row.queue.paused ? "Resume" : "Pause"}</Button>
        <Button size="sm" variant="outline" onClick={() => setEditing(!editing)}>{editing ? "Close editor" : "Edit subscription"}</Button>
        <Button size="sm" variant="outline" onClick={() => setShowHistory(!showHistory)}>{showHistory ? "Hide history" : "View history"}</Button>
      </div>
      {editing && <SubscriptionForm businessId={businessId} row={row} view={view} done={() => { setEditing(false); setFeedback({ text: "Subscription saved." }); refresh(); }} />}
      <form onSubmit={test} className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">Test delay (seconds)<Input name="delay" type="number" min={0} max={webhookDelayLimit} defaultValue={0} required /></label>
        <Button type="submit" disabled={busy} variant="secondary">Schedule test</Button>
      </form>
      <Message feedback={feedback} />
      {showHistory && <DeliveryHistory businessId={businessId} row={row} refreshKey={historyKey} />}
    </CardContent>
  </Card>;
}

function BusinessWebhooks({ businessId }: { businessId: string }) {
  const [view, setView] = useState<View>();
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    let active = true;
    getWebhooksAction({ businessId }).then((result) => {
      if (!active) return;
      setError(result.error ?? undefined);
      setView(result.data ?? undefined);
    }).catch(() => {
      if (active) setError("Webhook settings could not be loaded.");
    });
    return () => { active = false; };
  }, [businessId, revision]);

  if (error) return <p role="alert" className="text-destructive">{error}</p>;
  if (!view) return <p role="status">Loading webhook settings…</p>;
  return <>
    <Card><CardHeader><CardTitle>New subscription</CardTitle></CardHeader>
      <CardContent className="grid gap-3">
        <p className="text-sm text-muted-foreground">Choose one warehouse. A delivery matches any selected event and the exact order ID when provided. Use the same signing secret in your receiver.</p>
        {view.localReceiver && <p className="text-sm">Local receiver enabled at <code>http://127.0.0.1:55440/webhook</code>.</p>}
        {view.warehouses.length ? <SubscriptionForm businessId={businessId} view={view} done={refresh} /> : <p>Add a warehouse in Inventory before creating a subscription.</p>}
      </CardContent>
    </Card>
    {!view.subscriptions.length && <p className="text-sm text-muted-foreground">No webhook subscriptions yet.</p>}
    {view.subscriptions.map((row) => <SubscriptionCard key={row.id} row={row} businessId={businessId} view={view} refresh={refresh} />)}
  </>;
}

export default function WebhooksPage() {
  const { businessId } = useCurrentBusiness();
  return <main className="mx-auto grid w-full max-w-5xl gap-5 p-4 md:p-8">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Webhooks</h1>
      <Button asChild variant="outline"><Link href="/settings">Back to settings</Link></Button>
    </div>
    {businessId ? <BusinessWebhooks key={businessId} businessId={businessId} /> : <p>Select a business to view its webhooks.</p>}
  </main>;
}
