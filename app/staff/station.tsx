"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Boxes, ClipboardList, RefreshCw, Truck, Warehouse, Wifi, WifiOff } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import SignOutButton from "@/components/auth/SignOutButton";
import { selectStaffBusiness } from "@/actions/staff-warehouse";
import { clearWarehouseBrowserState, notifyWarehouseContextChange, watchWarehouseContextChange } from "@/lib/warehouse-browser-state";
import type { StationCommand, StationState, StationWarehouse } from "@/lib/staff-warehouse/contracts";
import { BarcodeInput } from "./barcode";
import { InstallWarehouse } from "./install";
import { input, InventoryRows, PackageDetail, ParcelRows, PickOrder, touch, ViewCard } from "./station-views";
import { useStationWrite } from "./use-station-write";

const endpoint = "/api/staff/warehouse";
const pollMilliseconds = 20000;
const tabs = [{ id: "inventory", label: "Inventory", icon: Boxes }, { id: "orders", label: "Orders", icon: ClipboardList },
  { id: "shipments", label: "Shipments", icon: Truck }] as const;
type Tab = typeof tabs[number]["id"];
type Connection = "loading" | "online" | "offline" | "unreachable" | "signed-out" | "denied";
const connectionLabels: Record<Connection, string> = {
  loading: "Checking connection", online: "Connected", offline: "Offline", unreachable: "Server unavailable",
  "signed-out": "Signed out", denied: "Access check required",
};
const selectStyle = "h-11 w-full rounded-md border border-input bg-background px-2 text-base";

function revoked(previous: StationWarehouse[], current: StationWarehouse[]) {
  const allowed = new Map(current.map((warehouse) => [warehouse.id, warehouse]));
  return previous.some((warehouse) => !allowed.has(warehouse.id) || (warehouse.canPack && !allowed.get(warehouse.id)?.canPack));
}

export function Station({ initialWarehouse, initialOrder, initialPackage }: {
  initialWarehouse: string; initialOrder: string; initialPackage: string;
}) {
  const [warehouse, setWarehouse] = useState(initialWarehouse);
  const [order, setOrder] = useState(initialOrder);
  const [parcel, setParcel] = useState(initialPackage);
  const [tab, setTab] = useState<Tab>(initialPackage ? "shipments" : initialOrder ? "orders" : "inventory");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [code, setCode] = useState("");
  const [number, setNumber] = useState("");
  const [tracking, setTracking] = useState("");
  const [record, setRecord] = useState<{ key: string; state: StationState } | null>(null);
  const [connection, setConnection] = useState<Connection>("loading");
  const [asOf, setAsOf] = useState<string>();
  const [error, setError] = useState("");
  const [filterError, setFilterError] = useState("");
  const [checking, setChecking] = useState(false);
  const [backgrounded, setBackgrounded] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [refreshCount, setRefresh] = useState(0);
  const savedContext = useRef<string | null>(null);
  const previousWarehouses = useRef<StationWarehouse[]>([]);
  const privateArea = useRef<HTMLDivElement>(null);
  const activeRequest = useRef<AbortController | null>(null);

  const refresh = () => setRefresh((current) => current + 1);
  function showPackage(id: string) {
    setTab("shipments"); setParcel(id); setTracking(""); setPage(1);
  }
  function showOrder(id: string) {
    setTab("orders"); setOrder(id); setNumber(""); setPage(1);
  }

  function forgetAccess() {
    clearWarehouseBrowserState();
    savedContext.current = null;
    previousWarehouses.current = [];
    setRecord(null);
    setAsOf(undefined);
    privateArea.current?.style.setProperty("visibility", "hidden");
  }

  const write = useStationWrite(refresh, showPackage, () => {
    activeRequest.current?.abort();
    forgetAccess();
    setConnection("denied");
    setError("The warehouse update was denied. Check your sign-in and warehouse access.");
  });
  const writeCleanup = useRef(write.invalidate);
  const restore = useRef(write.restore);
  useEffect(() => {
    writeCleanup.current = write.invalidate;
    restore.current = write.restore;
  }, [write.invalidate, write.restore]);

  function selectWarehouse(id: string) {
    write.leaveWarehouse();
    setWarehouse(id);
    setOrder("");
    setParcel("");
    setPage(1);
    setNumber("");
    setTracking("");
    setCode("");
    setSearch("");
    setTerm("");
    setFilterError("");
    setError("");
  }

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 280);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => watchWarehouseContextChange(() => {
    activeRequest.current?.abort();
    forgetAccess();
    writeCleanup.current();
    setWarehouse("");
    setOrder("");
    setParcel("");
    setCode("");
    setSearch("");
    setTerm("");
    setTracking("");
    setNumber("");
    setPage(1);
    setError("");
    setConnection("loading");
    setRefresh((count) => count + 1);
  }), []);

  useEffect(() => {
    function hide() {
      activeRequest.current?.abort();
      privateArea.current?.style.setProperty("visibility", "hidden");
      setBackgrounded(true);
    }
    function resume() {
      if (document.hidden) return;
      setConnection(navigator.onLine ? "loading" : "offline");
      setBackgrounded(false);
      setRefresh((count) => count + 1);
    }
    function changeVisibility() { if (document.hidden) hide(); else resume(); }
    function offline() {
      activeRequest.current?.abort();
      privateArea.current?.style.setProperty("visibility", "hidden");
      setConnection("offline");
      setChecking(false);
    }
    document.addEventListener("visibilitychange", changeVisibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    window.addEventListener("offline", offline);
    return () => {
      document.removeEventListener("visibilitychange", changeVisibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", offline);
    };
  }, []);

  const key = new URLSearchParams({
    tab, page: String(page), ...(warehouse ? { warehouse } : {}),
    ...(tab === "inventory" ? code ? { code } : term ? { q: term } : {} : {}),
    ...(tab === "orders" ? order ? { order } : number ? { number } : {} : {}),
    ...(tab === "shipments" ? parcel ? { package: parcel } : tracking ? { tracking } : {} : {}),
  }).toString();

  useEffect(() => {
    let mounted = true;
    let reading = false;
    async function load() {
      if (reading || document.hidden || backgrounded) return;
      if (!navigator.onLine) { setConnection("offline"); return; }
      reading = true;
      setChecking(true);
      const control = new AbortController();
      activeRequest.current?.abort();
      activeRequest.current = control;
      const deadline = window.setTimeout(() => control.abort("timeout"), 9000);
      try {
        const params = new URLSearchParams(key);
        if (savedContext.current) params.set("context", savedContext.current);
        const response = await fetch(endpoint + "?" + params, { cache: "no-store", signal: control.signal });
        const result = await response.json();
        if (!mounted || control.signal.aborted) return;
        if (!response.ok) {
          const scopeFailure = response.status === 401 || response.status === 403 || response.status === 409;
          if (scopeFailure) {
            forgetAccess();
            writeCleanup.current();
          }
          setConnection(response.status === 401 ? "signed-out" : response.status >= 500 ? "unreachable" : "denied");
          setError(response.status === 401 ? "" : result.error ?? "Warehouse details could not be loaded.");
          return;
        }
        const state = result as StationState;
        if ((savedContext.current && savedContext.current !== state.context) || revoked(previousWarehouses.current, state.warehouses)) {
          clearWarehouseBrowserState();
          writeCleanup.current();
        }
        savedContext.current = state.context;
        previousWarehouses.current = state.warehouses;
        setRecord({ key, state });
        setAsOf(state.asOf);
        setConnection("online");
        setError("");
        privateArea.current?.style.removeProperty("visibility");
        void restore.current(state.context, state.warehouses.filter(({ canPack }) => canPack).map(({ id }) => id), state.warehouse);
      } catch {
        if (mounted && (!control.signal.aborted || control.signal.reason === "timeout")) {
          setConnection(navigator.onLine ? "unreachable" : "offline");
          setError(navigator.onLine ? "Warehouse data could not be refreshed. Try again." : "");
        }
      } finally {
        window.clearTimeout(deadline);
        if (mounted) setChecking(false);
        reading = false;
      }
    }
    void load();
    const interval = window.setInterval(() => void load(), pollMilliseconds);
    return () => {
      mounted = false;
      window.clearInterval(interval);
      activeRequest.current?.abort();
    };
  }, [key, refreshCount, backgrounded]);

  const active = !backgrounded && connection === "online";
  const state = active ? record?.state : null;
  const view = record?.key === key && active ? state?.content : null;
  const selection = state?.context && state.warehouse && state.warehouse === warehouse
    ? { context: state.context, warehouseId: state.warehouse } : null;
  const canPack = !!selection && !!state?.warehouses.find((row) => row.id === selection.warehouseId)?.canPack;
  function save(command: StationCommand) {
    if (selection && canPack) void write.send(selection, command);
  }

  async function switchBusiness(id: string) {
    if (!id || switching || write.pending || write.unconfirmed) return;
    setSwitching(true);
    privateArea.current?.style.setProperty("visibility", "hidden");
    try {
      const result = await selectStaffBusiness(id);
      if (result.error) { privateArea.current?.style.removeProperty("visibility"); setError(result.error); }
      else notifyWarehouseContextChange();
    } catch {
      setError("Business selection could not be confirmed. Refresh to check access.");
      setConnection("unreachable");
    } finally { setSwitching(false); }
  }

  function changeTab(next: Tab) {
    setTab(next); setOrder(""); setParcel(""); setPage(1); setFilterError("");
  }
  function findOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("number") ?? "").trim();
    if (value && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2147483647)) {
      setFilterError("Enter a positive order number.");
      return;
    }
    setNumber(value);
    setPage(1);
    setFilterError("");
  }

  return <div className="min-h-dvh bg-muted/35 text-foreground">
    <header className="border-b bg-background [padding-top:env(safe-area-inset-top)]">
      <div className="mx-auto flex max-w-4xl items-center justify-between gap-2 px-3 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground"><Warehouse className="size-5" aria-hidden="true" /></div>
          <h1 className="text-lg font-semibold leading-tight sm:text-xl">Warehouse mobile</h1>
        </div>
        {(state || connection === "denied") && <SignOutButton returnTo="/staff" className={touch} />}
      </div>
    </header>
    <main className="mx-auto grid max-w-4xl gap-3 px-3 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:pt-6">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
        <div role="status" aria-live="polite" className="flex min-w-0 gap-2 text-sm">
          {active ? <Wifi aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> : <WifiOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />}
          <div><p className="font-medium">{connectionLabels[connection]}</p>
            <p className="text-xs text-muted-foreground">{asOf ? "Last updated " + new Date(asOf).toLocaleTimeString() : "No update received yet"}</p></div>
        </div>
        <Button type="button" variant="outline" className={touch} onClick={refresh} disabled={checking || connection === "offline"}>
          <RefreshCw aria-hidden="true" /> {checking ? "Checking…" : "Refresh"}
        </Button>
      </div>
      {write.feedback && <section className="grid gap-2 rounded-lg border bg-card p-3">
        <p role={write.feedback.type === "error" ? "alert" : "status"} className={write.feedback.type === "error" ? "text-sm text-destructive" : "text-sm"}>
          {write.feedback.text}
        </p>
        {write.unconfirmed && <div className="flex flex-wrap gap-2">
          {write.canRetry && <Button className={touch} type="button" disabled={!canPack || write.pending} onClick={write.retry}>Retry same request</Button>}
          <Button className={touch} type="button" variant="outline" disabled={!canPack || write.pending}
            onClick={() => selection && void write.check(selection)}>Check request status</Button>
        </div>}
      </section>}
      {error && <p role="alert" className="rounded-lg border bg-card p-3 text-sm text-destructive">{error}</p>}
      {connection === "signed-out" && <ViewCard title="Staff sign-in">
        <Button className={touch} asChild><Link href="/login?next=/staff" prefetch={false}>Sign in</Link></Button>
      </ViewCard>}
      {connection === "offline" && <p className="rounded-lg border bg-card p-3 text-sm">Reconnect to view warehouse data or retry updates.</p>}
      {connection === "denied" && <Button className={touch + " justify-self-start"} variant="outline" type="button" onClick={() => {
        savedContext.current = null; selectWarehouse(""); refresh();
      }}>Choose an authorized warehouse</Button>}
      <div ref={privateArea} className="grid min-w-0 gap-3">
        {state && <>
          <div className="grid min-w-0 gap-2 rounded-lg border bg-card p-3 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 text-sm font-medium">Business
              <select className={selectStyle} value={state.businessId ?? ""} disabled={switching || write.pending || write.unconfirmed}
                onChange={(event) => void switchBusiness(event.target.value)}>
                <option value="">Choose a business</option>
                {state.businesses.map((business) => <option key={business.id} value={business.id}>{business.name}</option>)}
              </select>
            </label>
            {state.businessId && <label className="grid min-w-0 gap-1 text-sm font-medium">Warehouse
              <select className={selectStyle} value={warehouse} disabled={switching || write.pending || write.unconfirmed}
                onChange={(event) => selectWarehouse(event.target.value)}>
                <option value="">Choose a warehouse</option>
                {state.warehouses.map((entry) => <option key={entry.id} value={entry.id}>{entry.name} ({entry.code})</option>)}
              </select>
            </label>}
          </div>
          {!state.businessId && <p className="text-sm text-muted-foreground">
            {state.businesses.length ? "Choose a business to see your warehouse access." : "You have no active business membership."}
          </p>}
          {state.businessId && !state.warehouses.length && <p className="text-sm text-muted-foreground">You have no warehouse access. Ask a business administrator for a grant.</p>}
          {!!state.warehouses.length && !warehouse && <p className="text-sm text-muted-foreground">Choose a warehouse to see inventory and orders.</p>}
          {warehouse && <>
            <nav aria-label="Warehouse sections" className="grid grid-cols-3 gap-1">
              {tabs.map(({ id, label, icon: Icon }) => <Button key={id} type="button" variant={tab === id ? "default" : "outline"}
                className="h-11 min-w-0 gap-1 px-1 text-xs sm:text-sm" aria-current={tab === id ? "page" : undefined} onClick={() => changeTab(id)}>
                <Icon aria-hidden="true" /> {label}
              </Button>)}
            </nav>
            {!view && tab !== "inventory" && <p role="status" className="text-sm text-muted-foreground">Loading warehouse data…</p>}
            {tab === "inventory" && <ViewCard title="Warehouse inventory">
              <label className="grid gap-1 text-sm font-medium">Search products
                <Input className={input} value={search} maxLength={100} placeholder="Name, SKU or barcode" type="search" onChange={(event) => {
                  setSearch(event.target.value); setCode(""); setPage(1);
                }} />
              </label>
              <BarcodeInput onCode={(value) => { setCode(value); setTerm(""); setSearch(""); setPage(1); }} />
              {code && <div className="flex flex-wrap items-center gap-2 text-sm">
                <p className="break-all">Exact code · {code}</p>
                <Button type="button" className={touch} variant="ghost" onClick={() => { setCode(""); setPage(1); }}>Clear code</Button>
              </div>}
              {view?.tab === "inventory" ? <InventoryRows rows={view.rows} />
                : <p role="status" className="text-sm text-muted-foreground">Loading warehouse inventory…</p>}
            </ViewCard>}
            {view?.tab === "orders" && (view.order ? <PickOrder key={view.order.id} order={view.order} allow={canPack} busy={write.pending}
              save={save} back={() => setOrder("")} openPackage={showPackage} /> : <ViewCard title="Warehouse orders">
              <form className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2" onSubmit={findOrder}>
                <label className="grid min-w-0 gap-1 text-sm font-medium">Order number
                  <Input className={input} name="number" inputMode="numeric" maxLength={10} defaultValue={number} />
                </label>
                <Button type="submit" className={touch} variant="outline">Find order</Button>
              </form>
              {filterError && <p role="alert" className="text-sm text-destructive">{filterError}</p>}
              {view.rows.length ? <ul className="grid gap-2 sm:grid-cols-2">{view.rows.map((row) => <li key={row.id} className="grid gap-2 rounded-lg border p-3">
                <h3 className="font-medium">Order #{row.number}</h3>
                {row.promisedOn && <p className="text-sm text-muted-foreground">Promised {row.promisedOn}</p>}
                <Button type="button" className={touch + " justify-self-start"} variant="outline" onClick={() => showOrder(row.id)}>Open order #{row.number}</Button>
              </li>)}</ul> : <p className="text-sm text-muted-foreground">No matching orders in this warehouse.</p>}
            </ViewCard>)}
            {view?.tab === "shipments" && (view.parcel ? <PackageDetail key={view.parcel.id} parcel={view.parcel} allow={canPack}
              busy={write.pending} save={save} back={() => setParcel("")} openOrder={showOrder} /> : <ViewCard title="Packages & shipments">
              <form className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2" onSubmit={(event) => {
                event.preventDefault();
                setTracking(String(new FormData(event.currentTarget).get("tracking") ?? "").trim()); setPage(1);
              }}>
                <label className="grid min-w-0 gap-1 text-sm font-medium">Tracking number
                  <Input className={input} name="tracking" maxLength={120} defaultValue={tracking} />
                </label>
                <Button type="submit" className={touch} variant="outline">Find shipment</Button>
              </form>
              <ParcelRows rows={view.rows} open={showPackage} />
            </ViewCard>)}
            {view && !order && !parcel && (page > 1 || view.more) && <nav aria-label="Results pages" className="flex items-center justify-between gap-1">
              <Button variant="outline" className={touch} type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="text-sm">Page {page}</span>
              <Button variant="outline" className={touch} type="button" disabled={!view.more || page >= 1000} onClick={() => setPage(page + 1)}>Next</Button>
            </nav>}
            {selection && !canPack && <p className="text-xs text-muted-foreground">View access. Picking, packing and shipment changes require Pack access.</p>}
          </>}
        </>}
      </div>
      <InstallWarehouse />
      {state && <Link href="/inventory" prefetch={false} className="flex min-h-11 items-center justify-start text-sm underline">Open full inventory</Link>}
    </main>
  </div>;
}

