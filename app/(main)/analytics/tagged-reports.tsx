"use client";

import { useState, type FormEvent } from "react";
import { getTaggedReportAction } from "@/actions/reporting-tags";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isCatalogTagTarget, reportTarget, tagReportQuery, tagTargetLabels, type TaggedReportInput } from "@/lib/reporting-tags";
import { Field, fieldText, selectClass, TagPanel, WarehouseOptions, type TagContext } from "./tag-controls";

type Report = NonNullable<Awaited<ReturnType<typeof getTaggedReportAction>>["data"]>;

function Table({ headers, rows }: { headers: string[]; rows: { key: string; cells: (string | number)[] }[] }) {
  return <div className="overflow-x-auto"><table className="w-full text-left text-sm">
    <thead><tr className="border-b">{headers.map((header, index) => <th scope="col" key={index} className="p-2">{header}</th>)}</tr></thead>
    <tbody>{rows.map((row) => <tr key={row.key} className="border-b last:border-0">{row.cells.map((value, index) => <td key={index} className="p-2">{value}</td>)}</tr>)}</tbody>
  </table></div>;
}

function Results({ report, query }: { report: Report; query: TaggedReportInput }) {
  const params = tagReportQuery(query);
  const showAmount = report.totals.length > 0;
  const catalog = isCatalogTagTarget(query.target);
  return <div className="grid gap-4">
    <TagPanel title="Grouped totals">
      <p role="status" className="text-sm">{report.rows.length} matching {report.rows.length === 1 ? "record" : "records"}
        {report.totals.map(({ currency, amount }) => <span key={currency}> · {currency} {amount}</span>)}</p>
      {!report.rows.length ? <p className="text-sm text-muted-foreground">No records match the current filters.</p> : <>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm" variant="outline"><a href={`/analytics/export?${params}`}>Export records CSV</a></Button>
          <Button asChild size="sm" variant="outline"><a href={`/analytics/export?${params}&format=groups`}>Export groups CSV</a></Button>
        </div>
        <Table headers={[...(report.groupBy.length ? report.groupBy : ["Group"]), "Records", ...(showAmount ? ["Total"] : [])]}
          rows={report.groups.map(({ labels, count, currency, amount }, index) => ({ key: String(index),
            cells: [...(labels.length ? labels : ["All records"]), count, ...(showAmount ? [`${currency} ${amount}`.trim()] : [])] }))} />
      </>}
    </TagPanel>
    {!!report.rows.length && <TagPanel title="Matching records">
      {report.rows.length > 100 && <p className="text-muted-foreground text-sm">Showing the first 100 records. The CSV contains all matching rows.</p>}
      <Table headers={["Reference", ...(catalog ? [] : ["Warehouse", "Date"]), ...(showAmount ? ["Amount"] : []), "Reporting tags"]}
        rows={report.rows.slice(0, 100).map((row) => ({ key: row.id, cells: [row.reference, ...(catalog ? [] : [row.warehouse, row.date]),
          ...(showAmount ? [`${row.currency} ${row.amount}`.trim()] : []), row.tags.map((tag) => {
            const category = report.categories.find(({ id }) => id === tag.categoryId)?.name ?? tag.categoryName;
            return `${category}: ${tag.currentName}${tag.archived ? " (archived)" : ""}`;
          }).join(" · ") || "Unassigned"] }))} />
    </TagPanel>}
  </div>;
}

export function TaggedReports({ context }: { context: TagContext }) {
  const targets = reportTarget.options.filter((target) => context.targets.includes(target));
  const [target, setTarget] = useState<TaggedReportInput["target"]>("SALE");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ query: TaggedReportInput; data: Report }>();
  const categories = context.categories.filter((category) => category.targets.includes(target));
  const catalog = isCatalogTagTarget(target);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const query = { target, warehouseId: fieldText(values, "warehouse") || undefined,
      from: fieldText(values, "from") || undefined, to: fieldText(values, "to") || undefined,
      valueIds: values.getAll("value").map(String), groupBy: [fieldText(values, "group1"), fieldText(values, "group2")].filter(Boolean) };
    setError("");
    setResult(undefined);
    setPending(true);
    try {
      const response = await getTaggedReportAction(query);
      if (response.data) setResult({ query, data: response.data });
      else setError(response.error);
    } catch { setError("The report could not be loaded. Try again."); }
    finally { setPending(false); }
  }

  return <div className="grid gap-4">
    <TagPanel title="Tagged report">
      <form onSubmit={submit} className="grid gap-3"><fieldset disabled={pending} className="grid gap-3">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Field title="Report type"><select className={selectClass} value={target} onChange={(event) => {
            setTarget(reportTarget.parse(event.target.value)); setResult(undefined); setError("");
          }}>{targets.map((type) => <option key={type} value={type}>{tagTargetLabels[type]}</option>)}</select></Field>
          {!catalog && <>
            <Field title="Report warehouse"><select name="warehouse" className={selectClass}><WarehouseOptions warehouses={context.warehouses} /></select></Field>
            <Field title="From date"><Input type="date" name="from" /></Field><Field title="To date"><Input type="date" name="to" /></Field>
          </>}
        </div>
        <div key={target} className="grid gap-3">
          {categories.length > 0 && <>
            <p className="text-muted-foreground text-sm">Match any selected value within each category and all selected categories. Groups count each record once under its exact combination of values.</p>
            <div className="grid gap-2 sm:grid-cols-2">{categories.map((category) => <fieldset key={category.id} className="rounded-md border px-3 pb-2">
              <legend className="px-1 text-sm font-medium">{category.name}</legend>
              {category.values.length ? <div className="flex flex-wrap gap-x-4 gap-y-2">{category.values.map((value) => <label key={value.id} className="flex items-center gap-2 text-sm">
                <input name="value" type="checkbox" value={value.id} />{value.name}{value.archivedAt ? " (archived)" : ""}
              </label>)}</div> : <p className="text-muted-foreground text-sm">No values.</p>}
            </fieldset>)}</div>
            <div className="grid gap-2 sm:grid-cols-2">
              {["First grouping", "Second grouping"].map((label, index) => <Field key={label} title={label}>
                <select name={`group${index + 1}`} className={selectClass}><option value="">None</option>
                  {categories.map((category) => <option value={category.id} key={category.id}>{category.name}</option>)}
                </select></Field>)}
            </div>
          </>}
        </div>
        <Button className="justify-self-start">{pending ? "Running report…" : "Run report"}</Button>
      </fieldset></form>
      {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
      {pending && <p role="status" className="text-muted-foreground text-sm">Loading tagged records…</p>}
    </TagPanel>
    {result && <Results report={result.data} query={result.query} />}
  </div>;
}
