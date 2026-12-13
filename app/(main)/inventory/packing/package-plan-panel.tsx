"use client";

import dynamic from "next/dynamic";
import { useEffect, useState, type FormEvent } from "react";
import { generatePackagePackingPlansAction, getPackagePackingPlanAction, savePackagePackingPlanAction } from "@/actions/packing-plans";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { maxUnits, orientation, orientations, type Layout, type PackingBox, type Placement, type PlanItem } from "@/lib/packing-plans/contracts";
import { useWorkflowWrite } from "@/lib/use-workflow-write";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

const PackingModel = dynamic(() => import("./packing-model").then((module) => module.PackingModel), {
  ssr: false, loading: () => <p role="status" className="text-sm">Loading 3D layout…</p>,
});
type View = NonNullable<Awaited<ReturnType<typeof getPackagePackingPlanAction>>["data"]>;
type Result = NonNullable<Awaited<ReturnType<typeof generatePackagePackingPlansAction>>["data"]>;
const select = "min-w-0 rounded-md border bg-background px-3 py-2 text-sm";
const labels = { RECOMMENDED: "Saved recommendation", MANUAL: "Verified manual layout", UNVERIFIED: "Unverified manual override" };
const read = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

function Arrangement({ box, items, layout }: { box: PackingBox; items: PlanItem[]; layout: Layout }) {
  return <div className="grid gap-2">
    <p className="text-sm font-medium">{box.name} · {box.size.join(" × ")} mm internal</p>
    <p className="text-sm">Volume used {layout.metrics.volumePercent}% · Gross mass {layout.metrics.grossGrams} / {box.maxGrossGrams} g ({layout.metrics.weightPercent}%)</p>
    <PackingModel box={box} items={items} layout={layout} />
  </div>;
}

function ManualPlacements({ box, items, seed, pending, save, cancel }: {
  box: PackingBox; items: PlanItem[]; seed?: Layout; pending: boolean; save: (placements: Placement[], reason: string) => void; cancel: () => void;
}) {
  const existing = new Map(seed?.placements.map((row) => [row.lineId + ":" + row.unit, row]));
  const rows = items.flatMap((item) => Array.from({ length: item.quantity }, (_, index) => ({ item, unit: index + 1 })));
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    save(rows.map(({ item, unit }, index) => ({
      lineId: item.lineId, unit, orientation: orientation.parse(read(form, index + "orientation")),
      at: [Number(read(form, index + "x")), Number(read(form, index + "y")), Number(read(form, index + "z"))],
    })), read(form, "reason"));
  }
  return <form onSubmit={submit} className="grid gap-3 rounded-md border p-3">
    <p className="text-sm font-medium">Manual placements in {box.name}</p>
    <p className="text-sm text-muted-foreground">Enter each unit’s lower corner in millimeters. X follows box length, Y follows width, and Z is height from the base. Placements must include wall cushioning and pass the same checks as recommendations.</p>
    <div className="max-h-72 space-y-2 overflow-auto">
      {rows.map(({ item, unit }, index) => {
        const previous = existing.get(item.lineId + ":" + unit);
        const allowed = item.measurement?.rotation === "FIXED" ? ["LWH"]
          : item.measurement?.rotation === "UPRIGHT" ? ["LWH", "WLH"] : orientations;
        return <fieldset key={item.lineId + ":" + unit} className="grid grid-cols-2 gap-2 rounded-md border p-2 sm:grid-cols-4">
          <legend className="px-1 text-sm">{item.sku} unit {unit}</legend>
          {(["X", "Y", "Z"] as const).map((axis, at) => <label key={axis} className="grid gap-1 text-sm">{axis} (mm)
            <Input name={index + axis.toLowerCase()} type="number" min={0} max={3000} step={1} required
              defaultValue={previous?.at[at] ?? box.paddingMm} /></label>)}
          <label className="grid gap-1 text-sm">Orientation<select className={select} name={index + "orientation"} defaultValue={previous?.orientation}>
            {allowed.map((value) => <option key={value}>{value}</option>)}
          </select></label>
        </fieldset>;
      })}
    </div>
    <label className="grid gap-1 text-sm">Manual placement reason<Input name="reason" required minLength={3} maxLength={300} /></label>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={pending}>Validate and save placements</Button>
      <Button type="button" size="sm" variant="outline" onClick={cancel}>Cancel placement edits</Button>
    </div>
  </form>;
}

export function PackagePlanPanel({ warehouseId, packageId, canPlan }: { warehouseId: string; packageId: string; canPlan: boolean }) {
  const { businessId } = useCurrentBusiness();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>();
  const [revision, setRevision] = useState<number>();
  const [before, setBefore] = useState<number>();
  const [refreshKey, setRefreshKey] = useState(0);
  const [result, setResult] = useState<Result>();
  const [selectedBoxId, setSelectedBoxId] = useState("");
  const [manual, setManual] = useState(false);
  const [override, setOverride] = useState(false);
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const refresh = () => setRefreshKey((value) => value + 1);
  const save = useWorkflowWrite(refresh);

  useEffect(() => {
    if (!businessId || !open) return;
    let active = true;
    void getPackagePackingPlanAction({ businessId, warehouseId, packageId, revision, before }).then((response) => {
      if (active) { setView(response.data ?? undefined); setError(response.error ?? ""); }
    }).catch(() => { if (active) setError("Packing plan history could not be loaded."); });
    return () => { active = false; };
  }, [businessId, warehouseId, packageId, open, revision, before, refreshKey]);

  if (!businessId) return null;
  const scope = { businessId, warehouseId, packageId };
  const selected = result?.choices.find(({ box }) => box.id === selectedBoxId);
  const box = view?.boxes.find(({ id }) => id === selectedBoxId)
    ?? (!selectedBoxId ? view?.boxes[0] : undefined);
  const input = view?.contents;
  const total = input?.items.reduce((sum, row) => sum + row.quantity, 0) ?? 0;
  const missing = input?.items.filter(({ measurement }) => !measurement) ?? [];

  async function generate() {
    setError("");
    setResult(undefined);
    setManual(false);
    setOverride(false);
    setGenerating(true);
    try {
      const response = await generatePackagePackingPlansAction(scope);
      if (response.data) {
        setResult(response.data);
        setSelectedBoxId(response.data.choices.find(({ layout }) => layout)?.box.id ?? response.data.choices[0]?.box.id ?? "");
      } else setError(response.error ?? "Recommendations could not be generated.");
    } catch { setError("Recommendations could not be generated. Try again."); }
    finally { setGenerating(false); }
  }

  function finish() {
    setRevision(undefined); setBefore(undefined); setResult(undefined); setManual(false); setOverride(false);
  }

  function saveRecommendation() {
    if (!result || !selected?.layout) return;
    void save.run({ ...scope, mode: "RECOMMENDED" as const, boxId: selected.box.id,
      expectedInputHash: result.hashes[selected.box.id], expectedPlanRevision: result.latestRevision },
    savePackagePackingPlanAction, "Packing recommendation saved", finish);
  }

  function saveManual(placements: Placement[], reason: string) {
    if (!box || !view) return;
    void save.run({ ...scope, mode: "MANUAL" as const, boxId: box.id, reason, placements,
      expectedInputHash: view.hashes[box.id], expectedPlanRevision: view.latestRevision },
    savePackagePackingPlanAction, "Verified manual layout saved", finish);
  }

  function saveOverride(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!view) return;
    const form = new FormData(event.currentTarget);
    const boxId = read(form, "box") || undefined;
    void save.run({ ...scope, mode: "UNVERIFIED" as const, boxId, reason: read(form, "reason"),
      expectedInputHash: boxId ? view.hashes[boxId] : view.baseHash, expectedPlanRevision: view.latestRevision },
    savePackagePackingPlanAction, "Unverified manual override recorded", finish);
  }

  const saved = view?.saved;
  return <details className="rounded-md border p-3" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-medium">Packing recommendations</summary>
    {open && <div className="mt-3 grid gap-3">
      <p className="text-sm text-muted-foreground">Estimated rectangular layouts. Check the actual carton, cushioning and handling before packing.</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!view && !error && <p role="status" className="text-sm">Loading packing plans…</p>}
      {view && <>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={generating || save.pending} onClick={() => { finish(); refresh(); }}>Refresh plan</Button>
          {canPlan && <Button size="sm" disabled={generating || save.pending} onClick={() => void generate()}>
            {generating ? "Generating…" : "Generate recommendations"}</Button>}
          {canPlan && <Button size="sm" variant="outline" disabled={save.pending} onClick={() => { setOverride(!override); setManual(false); }}>
            Manual override</Button>}
        </div>
        {generating && <p role="status" className="text-sm">Checking available box types…</p>}
        {canPlan && !view.boxes.length && <p className="text-sm">This warehouse has no active box types.</p>}
        {missing.length > 0 && <ul className="list-inside list-disc text-sm">
          {missing.map((item) => <li key={item.lineId} className="break-words">{item.sku} · {item.issues.join(" ")}</li>)}
        </ul>}
        {result?.error && <p role="status" className="text-sm">{result.error.message}</p>}
        {result && !result.error && result.choices.length > 0 && <section className="grid gap-3 rounded-md border p-3">
          <p className="text-sm font-medium">Box alternatives · smallest carton first</p>
          <ul className="grid gap-1 text-sm">{result.choices.map((choice) => <li key={choice.box.id}>
            <label className="flex items-start gap-2">
              <input className="mt-1" type="radio" name={"box-" + packageId} checked={selectedBoxId === choice.box.id}
                onChange={() => { setSelectedBoxId(choice.box.id); setManual(false); }} />
              <span>{choice.box.name} · {choice.box.size.join(" × ")} mm · {choice.layout
                ? choice.layout.metrics.volumePercent + "% volume, " + choice.layout.metrics.weightPercent + "% weight"
                : choice.error.message}</span>
            </label>
          </li>)}</ul>
          {selected?.layout && !manual && <Arrangement key={selected.box.id} box={selected.box} items={result.contents.items} layout={selected.layout} />}
          <div className="flex flex-wrap gap-2">
            {selected?.layout && !manual && <Button size="sm" disabled={save.pending || generating} onClick={saveRecommendation}>Save recommendation</Button>}
            {!manual && box && !missing.length && total > 0 && total <= maxUnits &&
              <Button size="sm" variant="outline" onClick={() => { setManual(true); setOverride(false); }}>Edit placements manually</Button>}
          </div>
        </section>}
        {manual && box && input && <ManualPlacements key={box.id} box={box} items={input.items} seed={selected?.layout} pending={save.pending}
          save={saveManual} cancel={() => setManual(false)} />}
        {override && <form onSubmit={saveOverride} className="grid gap-2 rounded-md border p-3">
          <p className="text-sm">Record a physical packing decision without verified placement geometry.</p>
          <label className="grid gap-1 text-sm">Override box (optional)<select name="box" className={select} defaultValue={box?.id ?? ""}>
            <option value="">No catalog box selected</option>
            {view.boxes.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>
          <label className="grid gap-1 text-sm">Override reason<Input name="reason" minLength={3} maxLength={300} required /></label>
          <div><Button size="sm" disabled={save.pending}>Record unverified override</Button></div>
        </form>}
        <section className="grid gap-2 rounded-md border p-3" aria-label="Saved packing plans">
          <p className="text-sm font-medium">Saved plans</p>
          {view.revisions.length > 0 && <div className="flex flex-wrap gap-2">
            <label className="flex items-center gap-2 text-sm">Plan revision<select value={revision ?? ""} className={select}
              onChange={(event) => { setRevision(Number(event.target.value) || undefined); setResult(undefined); }}>
              <option value="">Latest</option>
              {revision && !view.revisions.some((row) => row.revision === revision) && <option value={revision}>Revision {revision}</option>}
              {view.revisions.map((row) => <option key={row.revision} value={row.revision}>Revision {row.revision} · {labels[row.mode]}</option>)}
            </select></label>
            {before && <Button size="sm" variant="ghost" onClick={() => setBefore(undefined)}>Recent revisions</Button>}
            {view.next && <Button size="sm" variant="ghost" onClick={() => setBefore(view.next!)}>Older revisions</Button>}
          </div>}
          {!saved && <p className="text-sm">No packing plan saved.</p>}
          {saved && <>
            <p className="text-sm">{labels[saved.mode]} · Plan {saved.revision} · Package revision {saved.snapshot.packageRevision}
              {" · "}{saved.algorithmVersion} · Inputs v{saved.inputVersion}</p>
            {saved.stale && <p role="status" className="text-sm font-medium text-destructive">Stale plan. Package quantities, measurements or box settings have changed.</p>}
            {saved.reason && <p className="break-words text-sm">{saved.reason}</p>}
            {saved.snapshot.layout && saved.snapshot.box && !result && <Arrangement key={saved.revision} box={saved.snapshot.box}
              items={saved.snapshot.items} layout={saved.snapshot.layout} />}
            {!saved.snapshot.layout && saved.snapshot.box && <p className="text-sm">Recorded box {saved.snapshot.box.name}</p>}
          </>}
        </section>
      </>}
    </div>}
  </details>;
}
