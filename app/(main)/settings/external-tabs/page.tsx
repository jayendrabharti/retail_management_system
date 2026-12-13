"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { changeExternalTabAction, getExternalTabSettingsAction, saveExternalTabAction } from "@/actions/external-tabs";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  externalTabCapabilities, externalTabCapabilityLabels, externalTabRoleLabels, externalTabRoles, externalTabsChanged,
} from "@/lib/external-tabs/contracts";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

type Settings = NonNullable<Awaited<ReturnType<typeof getExternalTabSettingsAction>>["data"]>;
type Tab = Settings["tabs"][number];
type Notice = { text: string; error?: boolean };
const selectClass = "w-full rounded-md border border-input bg-background p-2 text-sm";

function Status({ notice }: { notice?: Notice }) {
  return notice ? <p role={notice.error ? "alert" : "status"} className={notice.error ? "text-sm text-destructive" : "text-sm"}>{notice.text}</p> : null;
}

function TabForm({ settings, businessId, tab, saved }: {
  settings: Settings; businessId: string; tab?: Tab; saved: () => void;
}) {
  const [restricted, setRestricted] = useState(!tab?.allMembers);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const requestId = useRef<string>(undefined);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNotice(undefined);
    const form = event.currentTarget;
    const read = new FormData(form);
    if (!tab) requestId.current ??= crypto.randomUUID();
    try {
      const result = await saveExternalTabAction({
        businessId, id: tab?.id, revision: tab?.revision, requestId: requestId.current,
        label: String(read.get("label")), destination: String(read.get("destination")),
        mode: read.get("mode") === "EMBED" ? "EMBED" : "LINK", allMembers: read.get("audience") === "all",
        roles: externalTabRoles.filter((role) => read.getAll("roles").includes(role)),
        memberIds: read.getAll("members").map(String),
        warehouseId: String(read.get("warehouseId") || "") || undefined,
        capability: externalTabCapabilities.find((capability) => capability === read.get("capability")),
      });
      if (result.data) {
        requestId.current = undefined;
        form.reset();
        setRestricted(!tab?.allMembers);
        setNotice({ text: "Tab added." });
        saved();
      } else setNotice({ text: result.error ?? "Tab could not be saved.", error: true });
    } catch {
      setNotice({ text: "The tab request could not be completed.", error: true });
    } finally { setBusy(false); }
  }

  return <form onSubmit={submit} className="grid gap-4">
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1 text-sm">Label<Input name="label" required maxLength={50} defaultValue={tab?.label} /></label>
      <label className="grid gap-1 text-sm">HTTPS destination<Input name="destination" type="url" required maxLength={1000}
        placeholder={settings.localFixture ? "https://127.0.0.1:55441/embed" : "https://portal.example.com/help"} defaultValue={tab?.destination} /></label>
      <label className="grid gap-1 text-sm">Opening mode<select name="mode" className={selectClass} defaultValue={tab?.mode ?? "LINK"}>
        <option value="LINK">Open externally</option>
        <option value="EMBED">Embed in SEED</option>
      </select></label>
      <label className="grid gap-1 text-sm">Visibility<select name="audience" className={selectClass}
        value={restricted ? "selected" : "all"} onChange={(event) => setRestricted(event.target.value === "selected")}>
        <option value="selected">Selected roles or members</option>
        <option value="all">All active business members</option>
      </select></label>
    </div>
    {restricted && <div className="grid gap-3 sm:grid-cols-2">
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-2 font-medium">Allowed roles</legend>
        {externalTabRoles.map((role) => <label key={role} className="flex items-center gap-2">
          <input name="roles" type="checkbox" value={role} defaultChecked={tab?.roles.includes(role)} /> {externalTabRoleLabels[role]}
        </label>)}
      </fieldset>
      <fieldset className="text-sm">
        <legend className="mb-2 font-medium">Allowed members</legend>
        <div className="grid max-h-40 gap-2 overflow-y-auto">
          {settings.members.map((member, index) => <label key={member.id} className="flex items-center gap-2">
            <input name="members" type="checkbox" value={member.id} defaultChecked={tab?.memberIds.includes(member.id)} />
            {member.user.fullName || `Member ${index + 1}`} ({externalTabRoleLabels[member.role]})
          </label>)}
          {!settings.members.length && <p className="text-muted-foreground">There are no named memberships to select.</p>}
        </div>
      </fieldset>
    </div>}
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1 text-sm">Warehouse restriction<select name="warehouseId" className={selectClass} defaultValue={tab?.warehouseId ?? ""}>
        <option value="">No warehouse restriction</option>
        {settings.warehouses.map((warehouse) => <option value={warehouse.id} key={warehouse.id}>{warehouse.name} ({warehouse.code})</option>)}
      </select></label>
      <label className="grid gap-1 text-sm">Required capability<select name="capability" className={selectClass} defaultValue={tab?.capability ?? ""}>
        <option value="">No capability required</option>
        {externalTabCapabilities.map((capability) => <option value={capability} key={capability}>{externalTabCapabilityLabels[capability]}</option>)}
      </select></label>
    </div>
    <p className="text-sm text-muted-foreground">A selected role or named member grants visibility. A warehouse requirement also needs the selected capability.</p>
    <div><Button type="submit" disabled={busy}>{busy ? "Saving…" : tab ? "Save changes" : "Add tab"}</Button></div>
    <Status notice={notice} />
  </form>;
}

function TabCard({ tab, earlier, later, settings, businessId, changed }: {
  tab: Tab; earlier: boolean; later: boolean; settings: Settings; businessId: string; changed: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();

  async function update(change: Parameters<typeof changeExternalTabAction>[0]["change"], message: string) {
    setNotice(undefined);
    setBusy(true);
    try {
      const result = await changeExternalTabAction({ businessId, id: tab.id, revision: tab.revision, change });
      if (result.data) {
        setNotice({ text: message });
        setConfirming(false);
        changed();
      } else setNotice({ text: result.error ?? "The change could not be saved.", error: true });
    } catch { setNotice({ text: "The tab request could not be completed.", error: true }); }
    finally { setBusy(false); }
  }

  return <Card>
    <CardHeader><CardTitle className="break-words">{tab.label}</CardTitle></CardHeader>
    <CardContent className="grid gap-3">
      <p className="text-sm">{tab.enabled ? "Enabled" : "Disabled"} · {tab.mode === "EMBED" ? "Embed in SEED" : "Open externally"} · {tab.allMembers ? "All active members" : "Selected roles or members"}</p>
      <p className="break-all text-sm text-muted-foreground">{tab.destination}</p>
      {tab.policyError && <p className="text-sm text-destructive">{tab.policyError}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setEditing((value) => !value)}>{editing ? "Close editor" : "Edit tab"}</Button>
        <Button size="sm" variant="outline" disabled={busy || !earlier} onClick={() => update("UP", "Tab moved up.")}>Move up</Button>
        <Button size="sm" variant="outline" disabled={busy || !later} onClick={() => update("DOWN", "Tab moved down.")}>Move down</Button>
        <Button size="sm" variant="outline" disabled={busy}
          onClick={() => update(tab.enabled ? "DISABLE" : "ENABLE", tab.enabled ? "Tab disabled." : "Tab enabled.")}>
          {tab.enabled ? "Disable tab" : "Enable tab"}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming((value) => !value)}>Remove tab</Button>
      </div>
      {confirming && <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm">Remove this tab from navigation and close access to its saved link?</p>
        <Button size="sm" variant="destructive" disabled={busy} onClick={() => update("REMOVE", "Tab removed.")}>Confirm removal</Button>
        <Button size="sm" variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
      </div>}
      {editing && <TabForm key={tab.revision} settings={settings} businessId={businessId} tab={tab} saved={() => {
        setEditing(false);
        setNotice({ text: "Changes saved." });
        changed();
      }} />}
      <Status notice={notice} />
    </CardContent>
  </Card>;
}

function BusinessTabs({ businessId }: { businessId: string }) {
  const [settings, setSettings] = useState<Settings>();
  const [notice, setNotice] = useState<Notice>();
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => {
    window.dispatchEvent(new Event(externalTabsChanged));
    setVersion((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    getExternalTabSettingsAction({ businessId }).then((result) => {
      if (!active) return;
      setSettings(result.data ?? undefined);
      setNotice(result.error ? { text: result.error, error: true } : undefined);
    }).catch(() => {
      if (active) setNotice({ text: "External tab settings could not be loaded.", error: true });
    });
    return () => { active = false; };
  }, [businessId, version]);

  if (!settings) return notice ? <Status notice={notice} /> : <p role="status">Loading external tabs…</p>;
  return <>
    <Status notice={notice} />
    <Card>
      <CardHeader><CardTitle>New tab</CardTitle></CardHeader>
      <CardContent className="grid gap-3">
        {settings.linkOrigins.length ? <>
          <p className="break-words text-sm">Approved links {settings.linkOrigins.join(", ")}</p>
          <p className="break-words text-sm">Approved embeds {settings.embedOrigins.join(", ") || "None configured"}</p>
          <p className="text-sm text-muted-foreground">Use a clean HTTPS address. For embedding, the destination must allow SEED to frame it.</p>
          <TabForm businessId={businessId} settings={settings} saved={reload} />
        </> : <p className="text-sm">Ask your deployment administrator to configure approved HTTPS origins before adding a tab.</p>}
      </CardContent>
    </Card>
    {!settings.tabs.length && <p className="text-sm text-muted-foreground">No external tabs yet.</p>}
    {settings.tabs.map((tab, index) => <TabCard key={tab.id} tab={tab} settings={settings} businessId={businessId}
      changed={reload} earlier={index > 0} later={index < settings.tabs.length - 1} />)}
  </>;
}

export default function ExternalTabsSettingsPage() {
  const { businessId } = useCurrentBusiness();
  return <main className="mx-auto grid w-full min-w-0 max-w-5xl gap-4 p-1 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">External tabs</h1>
      <Button asChild variant="outline"><Link href="/settings">Back to settings</Link></Button>
    </div>
    {businessId ? <BusinessTabs key={businessId} businessId={businessId} /> : <p>Select a business to manage external tabs.</p>}
  </main>;
}
