"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { listReportingTagRecordsAction, getReportingTagRecordAction, saveReportingTagRecordAction } from "@/actions/reporting-tags";
import { TagFields } from "@/components/reporting-tag-fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isCatalogTagTarget, readTagFields, tagTargetLabels, type TagTarget } from "@/lib/reporting-tags";
import { useWorkflowWrite } from "@/lib/use-workflow-write";
import { Field, fieldText, selectClass, TagPanel, WarehouseOptions, type TagContext } from "./tag-controls";

type RecordDetail = NonNullable<Awaited<ReturnType<typeof getReportingTagRecordAction>>["data"]>;
type RecordList = NonNullable<Awaited<ReturnType<typeof listReportingTagRecordsAction>>["data"]>;

export function TagAssignment({ context, initialTarget, initialRecord }: {
  context: TagContext; initialTarget?: TagTarget; initialRecord?: string;
}) {
  const [target, setTarget] = useState<TagTarget>(initialTarget ?? context.targets[0]);
  const [recordId, setRecordId] = useState(initialRecord ?? "");
  const [warehouseId, setWarehouseId] = useState("");
  const [search, setSearch] = useState("");
  const [version, setVersion] = useState(0);
  const [list, setList] = useState<RecordList>();
  const [record, setRecord] = useState<RecordDetail>();
  const [listError, setListError] = useState("");
  const [recordError, setRecordError] = useState("");
  const refresh = useCallback(() => setVersion((current) => current + 1), []);
  const { run, pending } = useWorkflowWrite(refresh);
  const categories = context.categories.filter((category) => category.targets.includes(target));
  const catalog = isCatalogTagTarget(target);

  useEffect(() => {
    let active = true;
    setList(undefined);
    setListError("");
    listReportingTagRecordsAction({ target, warehouseId: warehouseId || undefined, search: search || undefined }).then((result) => {
      if (active) { setList(result.data ?? undefined); setListError(result.error ?? ""); }
    }).catch(() => { if (active) setListError("Records could not be loaded. Refresh and try again."); });
    return () => { active = false; };
  }, [target, warehouseId, search, version]);

  useEffect(() => {
    let active = true;
    setRecord(undefined);
    setRecordError("");
    if (!recordId) return;
    getReportingTagRecordAction({ target, recordId }).then((result) => {
      if (active) { setRecord(result.data ?? undefined); setRecordError(result.error ?? ""); }
    }).catch(() => { if (active) setRecordError("Record tags could not be loaded. Refresh and try again."); });
    return () => { active = false; };
  }, [target, recordId, version]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!record?.canEdit) return;
    const values = readTagFields(new FormData(event.currentTarget), target);
    void run({ target, recordId, version: record.version, valueIds: values }, async (request) => {
      const result = await saveReportingTagRecordAction(request);
      return { applied: !!result.data?.applied, error: result.error };
    }, target === "CREDIT" && !record.creditRecorded ? "Return credit recorded" : "Reporting tags saved");
  }

  return <div className="grid gap-4">
    <TagPanel title="Assign reporting tags">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field title="Record type"><select className={selectClass} value={target} disabled={pending} onChange={(event) => {
          setTarget(event.target.value as TagTarget); setWarehouseId(""); setRecordId(""); setRecord(undefined); setList(undefined); setSearch("");
        }}>{context.targets.map((type) => <option value={type} key={type}>{tagTargetLabels[type]}</option>)}</select></Field>
        {!catalog && <Field title="Warehouse"><select className={selectClass} value={warehouseId} disabled={pending} onChange={(event) => {
          setWarehouseId(event.target.value); setRecordId(""); setRecord(undefined); setList(undefined);
        }}><WarehouseOptions warehouses={context.warehouses} /></select></Field>}
      </div>
      {catalog && <form onSubmit={(event) => { event.preventDefault(); setSearch(fieldText(new FormData(event.currentTarget), "search")); }} className="flex flex-wrap items-end gap-2">
        <Field title="Name or SKU"><Input key={target} name="search" maxLength={80} /></Field><Button variant="outline" disabled={pending}>Search</Button>
      </form>}
      {listError ? <p role="alert" className="text-destructive text-sm">{listError}</p> : !list && <p role="status" className="text-sm text-muted-foreground">Loading records…</p>}
      {list?.length === 0 && !recordId && <p className="text-muted-foreground text-sm">No eligible records match these filters.</p>}
      {!!(recordId || list?.length) && <Field title="Record"><select className={selectClass} value={recordId} disabled={pending}
        onChange={(event) => { setRecordId(event.target.value); setRecord(undefined); }}>
        <option value="">Choose a record</option>
        {recordId && !list?.some((entry) => entry.id === recordId) && <option value={recordId}>{record?.label ?? "Linked record"}</option>}
        {list?.map((entry) => <option value={entry.id} key={entry.id}>{entry.label}</option>)}
      </select></Field>}
      <Button type="button" size="sm" variant="outline" className="justify-self-start" disabled={pending} onClick={refresh}>Refresh records</Button>
    </TagPanel>
    {recordError && <p role="alert" className="text-destructive">{recordError}</p>}
    {recordId && !record && !recordError && <p role="status" className="text-muted-foreground text-sm">Loading record tags…</p>}
    {record && <TagPanel title={record.label}>
      {target === "CREDIT" && !record.creditRecorded && <p className="text-muted-foreground text-sm">Record this approved return’s value for reporting. Stock and ledger entries stay as posted.</p>}
      {!categories.length && <p className="text-muted-foreground text-sm">No tag categories apply to this record type.</p>}
      {!record.canEdit && <p className="text-muted-foreground text-sm">Your warehouse grant allows viewing these tags.</p>}
      <form key={`${target}:${recordId}:${record.version}`} className="grid gap-2" onSubmit={submit}>
        <fieldset disabled={pending || !record.canEdit} className="grid gap-2"><TagFields target={target} categories={categories}
          selected={record.selections.map(({ valueId }) => valueId)} />
          {record.canEdit && (categories.length > 0 || (target === "CREDIT" && !record.creditRecorded)) && <Button className="justify-self-start">
            {target === "CREDIT" && !record.creditRecorded ? "Record return credit" : "Save tags"}
          </Button>}
        </fieldset>
      </form>
      {record.history.length > 0 && <details className="text-sm"><summary className="cursor-pointer font-medium">Tag history</summary>
        <ul className="mt-2 space-y-1">{record.history.map((entry) => <li key={entry.version}>
          {new Date(entry.createdAt).toLocaleString()} · {entry.selections.map(({ categoryName, valueName }) => `${categoryName}: ${valueName}`).join(", ") || "No tags"}
        </li>)}</ul>
      </details>}
    </TagPanel>}
  </div>;
}
