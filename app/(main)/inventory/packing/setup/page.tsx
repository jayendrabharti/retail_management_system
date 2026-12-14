"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { getPackingSetupAction, savePackingBoxAction, saveProductPackingMeasurementAction } from "@/actions/packing-plans";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { lengthUnit, massUnit, maxBoxes, rotation, rotationLabels } from "@/lib/packing-plans/contracts";
import { useWorkflowWrite } from "@/lib/use-workflow-write";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

type Setup = NonNullable<Awaited<ReturnType<typeof getPackingSetupAction>>["data"]>;
type Product = Setup["products"][number];
type Box = Setup["boxes"][number];
type Scope = { businessId: string; warehouseId: string };
const selectStyle = "h-9 min-w-0 rounded-md border bg-background px-3 text-sm";
const read = (data: FormData, key: string) => String(data.get(key) ?? "").trim();

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1 text-sm font-medium">{label}{children}</label>;
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="grid gap-3">{children}</CardContent></Card>;
}

function SizeInputs({ stored, example, internal }: {
  stored?: readonly number[]; example?: NonNullable<Product["suggestedSize"]>; internal?: boolean;
}) {
  const prefix = internal ? "Internal " : "";
  return <>
    <Field label={internal ? "Internal length" : "Length"}><Input name="length" type="text" inputMode="decimal" defaultValue={example?.length ?? stored?.[0]} required /></Field>
    <Field label={prefix + (internal ? "width" : "Width")}><Input name="width" type="text" inputMode="decimal" defaultValue={example?.width ?? stored?.[1]} required /></Field>
    <Field label={prefix + (internal ? "height" : "Height")}><Input name="height" type="text" inputMode="decimal" defaultValue={example?.height ?? stored?.[2]} required /></Field>
    <Field label="Dimension unit"><select name="lengthUnit" className={selectStyle} defaultValue={example?.lengthUnit ?? "mm"}>
      {lengthUnit.options.map((value) => <option key={value}>{value}</option>)}
    </select></Field>
  </>;
}

function MassUnit({ label = "Mass unit" }: { label?: string }) {
  return <Field label={label}><select name="massUnit" defaultValue="g" className={selectStyle}>
    {massUnit.options.map((value) => <option key={value}>{value}</option>)}
  </select></Field>;
}

function physical(data: FormData) {
  return { length: read(data, "length"), width: read(data, "width"), height: read(data, "height"),
    lengthUnit: lengthUnit.parse(read(data, "lengthUnit")), massUnit: massUnit.parse(read(data, "massUnit")) };
}

function ProductForm({ scope, product, refresh }: { scope: Scope; product: Product; refresh: () => void }) {
  const [useLegacy, setUseLegacy] = useState(false);
  const { run, pending } = useWorkflowWrite(refresh);
  const saved = product.measurement;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    void run({ ...scope, productId: product.id, expectedVersion: saved?.version ?? 0, measurement: {
      ...physical(values), mass: read(values, "mass"), rotation: rotation.parse(read(values, "rotation")),
      fragile: values.has("fragile"), noTopLoad: values.has("noTopLoad"), minimumPaddingMm: Number(read(values, "minimumPaddingMm")),
    } }, saveProductPackingMeasurementAction, "Product measurements saved");
  }
  return <div className="grid gap-3 rounded-md border p-3">
    <p className="text-sm font-medium">{product.name} · {product.sku}{saved ? " · Measurement version " + saved.version : " · Needs measurements"}</p>
    <p className="break-words text-sm text-muted-foreground">Legacy dimensions {product.legacyDimensions ?? "missing"} · Legacy weight {product.legacyWeight ?? "missing"}</p>
    {product.issues.length > 0 && <ul className="list-inside list-disc text-sm">
      {product.issues.map((issue) => <li key={issue}>{issue}</li>)}
    </ul>}
    {!saved && product.suggestedSize && <div><Button type="button" size="sm" variant="outline" disabled={useLegacy}
      onClick={() => setUseLegacy(true)}>Use legacy dimensions</Button></div>}
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <SizeInputs key={String(useLegacy)} stored={saved?.size} example={useLegacy ? product.suggestedSize ?? undefined : undefined} />
      <Field label="Product mass"><Input name="mass" type="text" inputMode="decimal" defaultValue={saved?.massGrams} required /></Field>
      <MassUnit />
      <Field label="Allowed rotation"><select name="rotation" defaultValue={saved?.rotation ?? "FIXED"} className={selectStyle}>
        {rotation.options.map((value) => <option key={value} value={value}>{rotationLabels[value]}</option>)}
      </select></Field>
      <Field label="Minimum wall cushioning (mm)"><Input name="minimumPaddingMm" type="number" min={0} max={500} step={1}
        defaultValue={saved?.minimumPaddingMm ?? 0} required /></Field>
      <div className="grid gap-2 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" name="fragile" defaultChecked={saved?.fragile} />Fragile</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="noTopLoad" defaultChecked={saved?.noTopLoad} />No load above this item</label>
      </div>
      <div><Button disabled={pending}>Save measurements</Button></div>
    </form>
  </div>;
}

function BoxForm({ scope, saved, refresh }: { scope: Scope; saved?: Box; refresh: () => void }) {
  const { run, pending } = useWorkflowWrite(refresh);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    void run({ ...scope, boxId: saved?.id, expectedVersion: saved?.version ?? 0, definition: {
      ...physical(values), name: read(values, "name"), capacity: read(values, "capacity"), tare: read(values, "tare"),
      paddingMass: read(values, "paddingMass"), paddingMm: Number(read(values, "paddingMm")),
      enabled: values.has("enabled"), supportsFragile: values.has("fragile"),
    } }, savePackingBoxAction, saved ? "Box type updated" : "Box type created", () => { if (!saved) form.reset(); });
  }
  return <form onSubmit={submit} className="grid gap-3 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-3">
    <Field label="Box name"><Input name="name" defaultValue={saved?.name} required maxLength={80} /></Field>
    <SizeInputs stored={saved?.size} internal />
    <Field label="Maximum gross mass"><Input name="capacity" type="text" inputMode="decimal" defaultValue={saved?.maxGrossGrams} required /></Field>
    <Field label="Empty box mass"><Input name="tare" type="text" inputMode="decimal" defaultValue={saved?.tareGrams ?? 0} required /></Field>
    <Field label="Cushioning mass"><Input name="paddingMass" type="text" inputMode="decimal" defaultValue={saved?.paddingGrams ?? 0} required /></Field>
    <MassUnit label="Capacity and mass unit" />
    <Field label="Cushioning on each wall (mm)"><Input name="paddingMm" type="number" min={0} max={500} step={1}
      defaultValue={saved?.paddingMm ?? 0} required /></Field>
    <div className="grid gap-2 self-end text-sm">
      <label className="flex items-center gap-2"><input type="checkbox" name="fragile" defaultChecked={saved?.supportsFragile} />Approved for fragile items</label>
      <label className="flex items-center gap-2"><input type="checkbox" name="enabled" defaultChecked={saved?.enabled ?? true} />Active box type</label>
    </div>
    <div className="self-end"><Button disabled={pending}>Save box type</Button></div>
  </form>;
}

function SetupPage({ businessId }: { businessId: string }) {
  const [warehouseId, setWarehouse] = useState("");
  const [search, setSearch] = useState("");
  const [productId, setProduct] = useState("");
  const [boxId, setBox] = useState("");
  const [latest, setLatest] = useState<Setup>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => {
    let current = true;
    void getPackingSetupAction({ businessId, warehouseId: warehouseId || undefined, search: search || undefined }).then((response) => {
      if (current) { setLatest(response.data ?? undefined); setError(response.error ?? ""); }
    }).catch(() => { if (current) setError("Packing setup could not be loaded."); });
    return () => { current = false; };
  }, [businessId, warehouseId, search, revision]);
  const scope = { businessId, warehouseId };
  const product = latest?.products.find(({ id }) => id === productId);
  const box = latest?.boxes.find(({ id }) => id === boxId);
  return <main className="mx-auto grid w-full max-w-6xl gap-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-semibold">Packing setup</h1>
      <Button variant="outline" asChild><Link href="/inventory/packing">Packing &amp; shipments</Link></Button>
    </header>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!latest && !error && <p role="status" className="text-sm">Loading packing setup…</p>}
    {latest && <>
      <Field label="Setup warehouse"><select className={selectStyle} value={warehouseId} onChange={(event) => {
        setWarehouse(event.target.value); setBox(""); setProduct(""); setLatest(undefined);
      }}><option value="">Choose a warehouse</option>
        {latest.warehouses.map(({ id, name, code }) => <option key={id} value={id}>{name} ({code})</option>)}
      </select></Field>
      {warehouseId && <>
        <Panel title="Product measurements">
          <p className="text-sm text-muted-foreground">Verified measurements apply to this product across the business.</p>
          <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
            event.preventDefault(); setProduct(""); setSearch(read(new FormData(event.currentTarget), "search"));
          }}>
            <Field label="Product name or SKU"><Input name="search" maxLength={80} defaultValue={search} /></Field>
            <Button variant="outline">Search products</Button>
          </form>
          <Field label="Product"><select className={selectStyle} value={productId} onChange={(event) => setProduct(event.target.value)}>
            <option value="">Choose product</option>
            {latest.products.map((row) => <option key={row.id} value={row.id}>{row.name} ({row.sku}) · {row.measurement ? "Measured" : "Needs measurements"}</option>)}
          </select></Field>
          {latest.products.length === 0 && <p className="text-sm">No products match this search.</p>}
          {latest.moreProducts && <p className="text-sm text-muted-foreground">Showing 30 products. Search by name or SKU to narrow the list.</p>}
          {product && <ProductForm key={product.id + ":" + (product.measurement?.version ?? 0)} scope={scope} product={product} refresh={refresh} />}
        </Panel>
        <Panel title="Box types">
          <p className="text-sm text-muted-foreground">Each warehouse can have up to {maxBoxes} active box types. Use the measured internal dimensions.</p>
          <Field label="Box type"><select className={selectStyle} value={boxId} onChange={(event) => setBox(event.target.value)}>
            <option value="">New box type</option>
            {latest.boxes.map((row) => <option key={row.id} value={row.id}>{row.name}{!row.enabled ? " · Disabled" : ""}</option>)}
          </select></Field>
          <BoxForm key={warehouseId + ":" + (box?.id ?? "new") + ":" + (box?.version ?? 0)} scope={scope} saved={box} refresh={refresh} />
        </Panel>
      </>}
    </>}
  </main>;
}

export default function Page() {
  const { businessId } = useCurrentBusiness();
  return businessId ? <SetupPage key={businessId} businessId={businessId} /> :
    <main><h1 className="text-2xl font-semibold">Packing setup</h1><p>Select a business to continue.</p></main>;
}
