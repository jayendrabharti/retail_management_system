"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { beginAuthorizationAction, changeConnectionStatusAction, connectShopifyAction, getConnectionsAction, saveApiConnectionAction, testConnectionAction } from "@/actions/connections";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { connectionHealthLabels, connectionStatuses, localTestProviderId, localTestProviderName, type ConnectionSummary } from "@/lib/connections/types";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

type View = NonNullable<Awaited<ReturnType<typeof getConnectionsAction>>["data"]>;
type Message = { error: boolean; text: string };
const timestamp = (value: string | null) => value ? new Date(value).toLocaleString() : "—";

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="grid gap-3">{children}</CardContent></Card>;
}

function Feedback({ message }: { message?: Message }) {
  return message ? <p role={message.error ? "alert" : "status"} className={message.error ? "text-destructive text-sm" : "text-sm"}>{message.text}</p> : null;
}

function ApiKeyForm({ row, refresh }: { row?: ConnectionSummary; refresh: () => void }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setPending(true);
    setMessage(undefined);
    try {
      const result = await saveApiConnectionAction({ provider: localTestProviderId, connectionId: row?.id, apiKey: String(new FormData(form).get("apiKey") ?? "") });
      setMessage(result.error ? { text: result.error, error: true } : { text: row ? "Credential saved and verified." : "Connection created and verified.", error: false });
      if (result.data) refresh();
    } catch { setMessage({ text: "The connection request could not be confirmed. Refresh before trying again.", error: true }); }
    finally { form.reset(); setPending(false); }
  }
  return <form onSubmit={submit} className="grid gap-2">
    <label className="grid gap-1 text-sm font-medium">{row ? "Replacement API key" : "Local API key"}
      <Input autoComplete="new-password" name="apiKey" type="password" maxLength={4096} required spellCheck={false} />
    </label>
    <Button disabled={pending} className="justify-self-start">{pending ? "Verifying…" : row ? "Save replacement key" : "Create API connection"}</Button>
    <Feedback message={message} />
  </form>;
}

function AuthorizationForm({ row }: { row?: ConnectionSummary }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setMessage(undefined);
    try {
      const result = await beginAuthorizationAction({ provider: localTestProviderId, connectionId: row?.id,
        accountHint: row?.externalAccountId ?? String(form.get("account") ?? "") });
      if (result.data?.to.startsWith("/settings/connections/authorize/")) { window.location.assign(result.data.to); return; }
      setMessage({ text: result.error ?? "Could not start local authorization.", error: true });
    } catch { setMessage({ text: "Could not start local authorization. Try again.", error: true }); }
    finally { setPending(false); }
  }
  return <form onSubmit={submit} className="grid gap-2">
    {!row && <label className="grid gap-1 text-sm font-medium">Local account name
      <Input name="account" placeholder="sample-account" pattern="[a-z][a-z0-9\-]{2,39}" maxLength={40} required />
    </label>}
    <Button disabled={pending} variant="outline" className="justify-self-start">{pending ? "Starting…" : row ? "Reconnect local authorization" : "Authorize local test account"}</Button>
    <Feedback message={message} />
  </form>;
}

function ShopifyConnectForm({ row, refresh }: { row?: ConnectionSummary; refresh: () => void }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    try {
      const result = await connectShopifyAction({ shop: row?.accountLabel ?? String(form.get("shop") ?? ""), connectionId: row?.id });
      setMessage(result.error ? { text: result.error, error: true } : { text: "Shopify development store verified.", error: false });
      if (result.data) refresh();
    } catch { setMessage({ text: "The Shopify connection could not be verified.", error: true }); }
    finally { setPending(false); }
  }
  return <form onSubmit={submit} className="grid gap-2">
    {!row && <label className="grid gap-1 text-sm font-medium">Shopify store domain
      <Input name="shop" type="text" autoComplete="off" placeholder="your-test-store.myshopify.com" maxLength={80} required />
    </label>}
    <div><Button type="submit" disabled={pending}>{pending ? "Verifying…" : row ? "Reconnect Shopify" : "Connect Shopify"}</Button></div>
    <Feedback message={message} />
  </form>;
}

function ConnectionCard({ row, available, refresh }: { row: ConnectionSummary; available: boolean; refresh: () => void }) {
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState<Message>();
  async function update(change: "test" | "pause" | "resume" | "disconnect") {
    if (pending) return;
    setPending(true);
    setMessage(undefined);
    try {
      const result = change === "test" ? await testConnectionAction(row.id) : await changeConnectionStatusAction({ connectionId: row.id, change });
      const labels = { test: "Connection verified.", pause: "Connection paused.", resume: "Connection resumed.", disconnect: "Connection disconnected." };
      setMessage(result.error ? { text: result.error, error: true } : { text: labels[change], error: false });
      if (change === "disconnect" && result.data) setConfirm(false);
      refresh();
    } catch { setMessage({ text: "The request could not be confirmed. Refresh and try again.", error: true }); }
    finally { setPending(false); }
  }
  const active = row.status === "ACTIVE";
  const disconnected = row.status === "DISCONNECTED";
  return <Panel title={row.accountLabel}>
    <dl className="grid grid-cols-2 gap-2 text-sm">
      <dt className="text-muted-foreground">Provider</dt><dd>{row.provider === localTestProviderId ? localTestProviderName : "Shopify development store"}</dd>
      <dt className="text-muted-foreground">External account</dt><dd>{row.externalAccountId}</dd>
      <dt className="text-muted-foreground">Authentication</dt><dd>{row.provider === "shopify" ? "Client credentials" : row.authMethod === "API_KEY" ? "API key" : "Local authorization"}</dd>
      <dt className="text-muted-foreground">Credential</dt><dd>{row.hasCredential ? "•••••• (stored)" : "Cleared"}</dd>
      <dt className="text-muted-foreground">Status</dt><dd>{connectionStatuses[row.status]}</dd>
      <dt className="text-muted-foreground">Health</dt><dd>{connectionHealthLabels[row.health]}</dd>
      <dt className="text-muted-foreground">Scopes</dt><dd>{row.scopes.join(", ") || "—"}</dd>
      <dt className="text-muted-foreground">Expires</dt><dd>{timestamp(row.expiresAt)}</dd>
      <dt className="text-muted-foreground">Last checked</dt><dd>{timestamp(row.lastCheckedAt)}</dd>
    </dl>
    {row.lastError && <p className="text-destructive text-sm">{row.lastError}</p>}
    <div className="flex flex-wrap gap-2">
      {active && <Button disabled={pending || !available} size="sm" variant="outline" onClick={() => void update("test")}>Test connection</Button>}
      {active && <Button disabled={pending} size="sm" variant="outline" onClick={() => void update("pause")}>Pause</Button>}
      {row.status === "PAUSED" && <Button disabled={pending} size="sm" variant="outline" onClick={() => void update("resume")}>Resume</Button>}
      {!disconnected && <Button disabled={pending} size="sm" variant="ghost" onClick={() => setConfirm(true)}>Disconnect</Button>}
    </div>
    {confirm && !disconnected && <div className="grid gap-2 rounded-md border p-3 text-sm">
      <p>Disconnecting clears the stored credential and revokes this connection for new work in SEED.</p>
      <div className="flex gap-2"><Button disabled={pending} size="sm" variant="destructive" onClick={() => void update("disconnect")}>Confirm disconnect</Button>
        <Button disabled={pending} size="sm" variant="outline" onClick={() => setConfirm(false)}>Cancel</Button></div>
    </div>}
    {available && <details className="grid gap-2 rounded-md border p-3 text-sm">
      <summary className="cursor-pointer font-medium">{row.authMethod === "API_KEY" ? "Rotate or reconnect API key" : "Reconnect authorization"}</summary>
      <div className="mt-3">{row.provider === "shopify" ? <ShopifyConnectForm row={row} refresh={refresh} /> :
        row.authMethod === "API_KEY" ? <ApiKeyForm row={row} refresh={refresh} /> : <AuthorizationForm row={row} />}</div>
    </details>}
    {pending && <p role="status" className="text-muted-foreground text-sm">Updating connection…</p>}
    <Feedback message={message} />
  </Panel>;
}

function Connections() {
  const [view, setView] = useState<View>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    getConnectionsAction().then((result) => {
      if (active) { setView(result.data ?? undefined); setError(result.error ?? ""); }
    }).catch(() => { if (active) { setView(undefined); setError("Connections could not be loaded. Refresh and try again."); } });
    return () => { active = false; };
  }, [version]);
  if (error) return <><p role="alert" className="text-destructive">{error}</p><Button variant="outline" onClick={refresh}>Refresh</Button></>;
  if (!view) return <p role="status" className="text-muted-foreground">Loading connections…</p>;
  const local = view.providers.find((provider) => provider.id === localTestProviderId);
  const shopify = view.providers.find((provider) => provider.id === "shopify");
  return <div className="grid gap-4">
    <Panel title="Shopify development store">
      <p className="text-sm text-muted-foreground">Install the Shopify app on a development store in the same organization, then connect its approved myshopify.com domain.</p>
      {shopify?.enabled ? <ShopifyConnectForm refresh={refresh} /> :
        <p role="status" className="text-sm text-muted-foreground">Set the Shopify app credentials and business-to-store binding on the server to enable this connection.</p>}
      <Link href="/bills/channels" className="text-sm underline">Manage commerce channels</Link>
    </Panel>
    <Panel title={localTestProviderName}>
      <p className="text-muted-foreground text-sm">For loopback testing with synthetic accounts. The adapter grants <code>fixture:read</code>.</p>
      {local?.enabled ? <>
        <div className="grid gap-4 sm:grid-cols-2">
          {local.allowsAuthorization && <AuthorizationForm />}
          {local.allowsApiKey && <ApiKeyForm refresh={refresh} />}
        </div>
        <p className="text-muted-foreground text-sm">Create a test API key from the enhancement terminal. The command prints the path to the key file.</p>
        <code className="overflow-x-auto rounded bg-muted p-2 text-xs">node scripts/workspace-connections.cjs mint {view.businessId} sample-api</code>
      </> : <p role="status" className="text-muted-foreground text-sm">To enable the local adapter, run <code>node scripts/workspace-connections.cjs configure</code> in the enhancement workspace and restart the app.</p>}
    </Panel>
    <div className="flex items-center justify-between gap-2"><h2 className="text-lg font-semibold">Business connections</h2>
      <Button type="button" size="sm" variant="outline" onClick={refresh}>Refresh</Button></div>
    {view.connections.length ? <div className="grid gap-4 lg:grid-cols-2">{view.connections.map((row) => <ConnectionCard key={row.id} row={row}
      available={!!view.providers.find((provider) => provider.id === row.provider)?.enabled} refresh={refresh} />)}</div>
      : <p className="text-muted-foreground text-sm">No connections for this business yet.</p>}
  </div>;
}

export default function ConnectionsPage() {
  const { businessId } = useCurrentBusiness();
  return <main className="mx-auto grid w-full max-w-5xl gap-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-semibold">Connections</h1>
      <Button asChild variant="outline"><Link href="/settings">Business Settings</Link></Button></div>
    {businessId ? <Connections key={businessId} /> : <p>Select a business in the sidebar.</p>}
  </main>;
}
