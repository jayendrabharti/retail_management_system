"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { ReportingTagLink } from "@/components/reporting-tag-fields";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useCurrentBusiness } from "@/providers/BusinessProvider";
import { transferStockAction } from "@/actions/inventory";
import {
  addWarehouseMemberAction, createWarehouseAction, getWarehouseInventoryAction,
  getWarehouseOptionsAction, receiveWarehouseStockAction, setWarehouseGrantAction,
} from "@/actions/warehouses";

type Options = NonNullable<Awaited<ReturnType<typeof getWarehouseOptionsAction>>["data"]>;
type Rows = NonNullable<Awaited<ReturnType<typeof getWarehouseInventoryAction>>["data"]>;
type Result = { error: string | null; applied?: boolean };
const permissions = { canView: "View", canReceive: "Receive", canPack: "Pack", canTransfer: "Transfer" } as const;
const permissionKeys = Object.keys(permissions) as (keyof typeof permissions)[];
const value = (data: FormData, field: string) => String(data.get(field) ?? "");
const selectStyle = "border-input bg-background rounded-md border px-3 py-2 text-sm";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1.5 text-sm font-medium">{label}{children}</label>;
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent>{children}</CardContent></Card>;
}

function choices(warehouses: Options["warehouses"]) {
  return warehouses.map((warehouse) => <option value={warehouse.id} key={warehouse.id}>{warehouse.name} ({warehouse.code})</option>);
}

function StockForm({ options, transfer, refresh }: { options: Options; transfer: boolean; refresh: () => void }) {
  const allowed = options.warehouses.filter((warehouse) => options.isAdmin ||
    warehouse.grants.some((grant) => transfer ? grant.canTransfer : grant.canReceive));
  const [from, setFrom] = useState("");
  const [source, setSource] = useState<Rows>([]);
  const [loading, setLoading] = useState(false);
  const [sourceError, setSourceError] = useState("");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const keys = useRef(new Map<string, string>());
  const mayReadSource = allowed.some((warehouse) => warehouse.id === from);

  useEffect(() => {
    setSource([]);
    setSourceError("");
    if (!from || !mayReadSource || !transfer) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    getWarehouseInventoryAction({ warehouseId: from }).then((result) => {
      if (!active) return;
      setSource(result.data ?? []);
      setSourceError(result.error ?? "");
    }).catch(() => {
      if (active) setSourceError("Source stock could not be loaded.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [from, mayReadSource, options, transfer]);

  if (allowed.length < (transfer ? 2 : 1)) return null;
  const title = transfer ? "Transfer stock" : "Receive stock";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const productId = value(data, "product");
    const warehouseId = value(data, "destination");
    const quantity = Number(value(data, "quantity"));
    const key = JSON.stringify([from, warehouseId, productId, quantity]);
    const operationId = keys.current.get(key) ?? crypto.randomUUID();
    keys.current.set(key, operationId);
    busy.current = true;
    setPending(true);
    try {
      const result = transfer
        ? await transferStockAction({ fromWarehouseId: from, toWarehouseId: warehouseId, productId, quantity, operationId })
        : await receiveWarehouseStockAction({ warehouseId, productId, quantity, operationId });
      if (result.error) toast.error(result.error);
      else {
        keys.current.delete(key);
        toast.success(result.applied ? (transfer ? "Stock transferred" : "Stock received") : "This operation was already recorded.");
        form.reset();
        setFrom("");
      }
      refresh();
    } catch {
      toast.error("The request could not be confirmed. Retry with the same values.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <Panel title={title}><form className="grid gap-3" onSubmit={submit}>
    {transfer && <Field label="From warehouse"><select className={selectStyle} value={from} required onChange={(event) => setFrom(event.target.value)}>
      <option value="">Select a source</option>{choices(allowed)}
    </select></Field>}
    <Field label={transfer ? "To warehouse" : "Receiving warehouse"}><select className={selectStyle} name="destination" key={from} required>
      <option value="">Select a warehouse</option>{choices(allowed.filter((warehouse) => warehouse.id !== from))}
    </select></Field>
    <Field label={transfer ? "Product to transfer" : "Product to receive"}><select className={selectStyle} name="product" key={`product-${from}`} required>
      <option value="">Select a product</option>
      {transfer ? (mayReadSource ? source : []).map((row) => <option key={row.id} value={row.product.id}>{row.product.name} · {row.availableQty} available</option>)
        : options.products.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.sku})</option>)}
    </select></Field>
    {loading && <p role="status" className="text-muted-foreground text-sm">Loading source stock…</p>}
    {sourceError && <p role="alert" className="text-destructive text-sm">{sourceError}</p>}
    {transfer && from && !loading && !sourceError && !source.length && <p className="text-muted-foreground text-sm">No stock in the source warehouse.</p>}
    <Field label={transfer ? "Transfer quantity" : "Received quantity"}><Input name="quantity" type="number" min="1" step="1" required /></Field>
    <Button className="justify-self-start" disabled={pending || (transfer ? !mayReadSource || !source.length : !options.products.length)}>{pending ? "Saving…" : title}</Button>
  </form></Panel>;
}

function Management({ options, refresh }: { options: Options; refresh: () => void }) {
  const [memberId, setMemberId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [pending, setPending] = useState(false);
  const grant = options.warehouses.find((warehouse) => warehouse.id === warehouseId)?.grants.find((grant) => grant.memberId === memberId);

  async function submit(event: FormEvent<HTMLFormElement>, action: (data: FormData) => Promise<Result>, message: string, reset = true) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    setPending(true);
    try {
      const result = await action(new FormData(form));
      if (result.error) toast.error(result.error);
      else {
        toast.success(message);
        if (reset) form.reset();
        refresh();
      }
    } catch {
      toast.error("The request could not be confirmed. Refresh and try again.");
    } finally {
      setPending(false);
    }
  }

  return <div className="grid gap-5 lg:grid-cols-2">
    <Panel title="Warehouse management">
      <form className="grid gap-3" onSubmit={(event) => submit(event, (data) => createWarehouseAction({ code: value(data, "code"), name: value(data, "name") }), "Warehouse created")}>
        <Field label="Warehouse name"><Input name="name" maxLength={80} required /></Field>
        <Field label="Warehouse code"><Input name="code" maxLength={20} placeholder="EAST-01" required /></Field>
        <Button disabled={pending} className="justify-self-start">Create warehouse</Button>
      </form>
      <ul className="mt-5 divide-y text-sm">{options.warehouses.map((warehouse) => <li className="flex justify-between gap-4 py-2" key={warehouse.id}>{warehouse.name}<span className="text-muted-foreground">{warehouse.code}</span></li>)}</ul>
    </Panel>
    <Panel title="Staff access">
      <form className="mb-4 flex flex-wrap items-end gap-3 border-b pb-4" onSubmit={(event) => submit(event, (data) => addWarehouseMemberAction(value(data, "phone")), "Business member added")}>
        <Field label="Registered staff phone"><Input name="phone" type="tel" placeholder="+91…" required /></Field>
        <Button disabled={pending} variant="outline">Add member</Button>
      </form>
      <form className="grid gap-3" onSubmit={(event) => submit(event, (data) => setWarehouseGrantAction({
        warehouseId, memberId, grant: { canView: data.has("canView"), canReceive: data.has("canReceive"), canPack: data.has("canPack"), canTransfer: data.has("canTransfer") },
      }), "Warehouse access saved", false)}>
        <Field label="Staff member"><select className={selectStyle} value={memberId} onChange={(event) => setMemberId(event.target.value)} required>
          <option value="">Select a member</option>
          {options.members.filter((member) => member.role !== "BUSINESS_OWNER").map((member) => <option key={member.id} value={member.id}>{member.user.fullName || member.user.phone} ({member.role})</option>)}
        </select></Field>
        <Field label="Access warehouse"><select className={selectStyle} value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)} required>
          <option value="">Select a warehouse</option>{choices(options.warehouses)}
        </select></Field>
        <fieldset key={JSON.stringify([warehouseId, memberId, grant])} className="flex flex-wrap gap-4 text-sm">
          <legend className="mb-2 font-medium">Permissions</legend>
          {permissionKeys.map((key) => <label key={key} className="flex items-center gap-1.5"><input name={key} type="checkbox" defaultChecked={grant?.[key]} />{permissions[key]}</label>)}
        </fieldset>
        <p className="text-muted-foreground text-xs">View is required for other permissions. Clear all permissions to revoke access.</p>
        <Button disabled={pending || !memberId || !warehouseId} className="justify-self-start">Save access</Button>
      </form>
    </Panel>
  </div>;
}

export default function InventoryPage() {
  const { businessId } = useCurrentBusiness();
  const [options, setOptions] = useState<Options | null>(null);
  const [rows, setRows] = useState<Rows | null>(null);
  const [error, setError] = useState("");
  const [warehouse, setWarehouse] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [version, setVersion] = useState(0);
  const [checking, setChecking] = useState(true);
  const refresh = useCallback(() => {
    setChecking(true);
    setRows(null);
    setVersion((version) => version + 1);
  }, []);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    setWarehouse(query.get("warehouse") ?? "");
    setSearch(query.get("q") ?? "");
    setFilter(query.get("q") ?? "");
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [refresh]);

  useEffect(() => {
    if (!businessId) return;
    let active = true;
    setChecking(true);
    setRows(null);
    setError("");
    Promise.all([getWarehouseOptionsAction(),
      getWarehouseInventoryAction({ warehouseId: warehouse || undefined, search: filter }),
    ]).then(([allowed, inventory]) => {
      if (!active) return;
      setOptions(allowed.data);
      setRows(inventory.data);
      setError(allowed.error || inventory.error || "");
    }).catch(() => {
      if (active) {
        setOptions(null);
        setError("Inventory could not be loaded. Refresh and try again.");
      }
    }).finally(() => {
      if (active) setChecking(false);
    });
    return () => { active = false; };
  }, [businessId, warehouse, filter, version]);

  const exportParams = new URLSearchParams();
  if (warehouse) exportParams.set("warehouse", warehouse);
  if (filter) exportParams.set("q", filter);
  return <div className="mx-auto grid w-full max-w-6xl gap-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Inventory</h1>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" asChild><Link href="/staff" prefetch={false}>Warehouse mobile</Link></Button>
        {options?.isAdmin && <Button variant="outline" asChild><a href="/inventory/catalog">Product catalog</a></Button>}
        <Button variant="outline" asChild><Link href="/inventory/orders" prefetch={false}>Orders &amp; backorders</Link></Button>
        <Button variant="outline" asChild><Link href="/inventory/packing" prefetch={false}>Packing &amp; shipments</Link></Button>
      </div>
    </div>
    {!businessId ? <p>Select a business in the sidebar to view inventory.</p> : <>
      <Panel title="Warehouse stock">
        <form className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto_auto]" onSubmit={(event) => { event.preventDefault(); setFilter(search.trim()); }}>
          <Field label="Warehouse"><select className={selectStyle} value={warehouse} onChange={(event) => setWarehouse(event.target.value)}>
            <option value="">All accessible warehouses</option>{choices(checking ? [] : options?.warehouses ?? [])}
          </select></Field>
          <Field label="Product or SKU"><Input value={search} maxLength={100} onChange={(event) => setSearch(event.target.value)} /></Field>
          <Button type="submit" variant="outline">Search</Button>
          <Button type="button" variant="outline" onClick={refresh}>Refresh</Button>
        </form>
        {error && <p role="alert" className="text-destructive mt-4 text-sm">{error}</p>}
        {!rows && !error && <p role="status" className="text-muted-foreground mt-4 text-sm">Loading warehouse inventory…</p>}
        {rows && <>
          <div className="mt-4 flex items-center justify-between gap-4">
            <p className="text-muted-foreground text-sm">{rows.length ? `${rows.length} stock rows` : options?.warehouses.length ? "No stock matches these filters." : "You have no warehouse grants. Ask a business administrator for access."}</p>
            {!!options?.warehouses.length && <Button asChild variant="outline"><a href={`/inventory/export?${exportParams}`}>Export CSV</a></Button>}
          </div>
          {!!rows.length && <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm">
            <thead><tr className="border-b">{["Warehouse", "Product", "SKU", "On hand", "Reserved", "Available", ...(options?.isAdmin ? ["Tags"] : [])].map((label) => <th scope="col" className="p-2" key={label}>{label}</th>)}</tr></thead>
            <tbody>{rows.map((row) => <tr className="border-b last:border-0" key={row.id}>{[row.warehouse.name, row.product.name, row.product.sku, row.quantity, row.reservedQty, row.availableQty].map((item, index) => <td key={index} className="p-2 tabular-nums">{item}</td>)}
              {options?.isAdmin && <td className="p-2"><ReportingTagLink target="ITEM" recordId={row.product.id} /></td>}</tr>)}</tbody>
          </table></div>}
        </>}
      </Panel>
      <div hidden={checking}>
        {options?.isAdmin && <Management options={options} refresh={refresh} />}
        {options && <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <StockForm options={options} transfer={false} refresh={refresh} />
          <StockForm options={options} transfer refresh={refresh} />
        </div>}
      </div>
    </>}
  </div>;
}
