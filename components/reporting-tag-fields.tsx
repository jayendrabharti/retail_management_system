"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getInitialTagCategoriesAction } from "@/actions/reporting-tags";
import { tagFieldsName, tagRecordUrl, tagTargetLabels, type TagCategory, type TagTarget } from "@/lib/reporting-tags";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

export function ReportingTagLink({ target, recordId }: { target: TagTarget; recordId: string }) {
  return <Link className="text-sm underline" prefetch={false} href={tagRecordUrl(target, recordId)}>Reporting tags</Link>;
}

export function TagFields({ target, categories, selected = [], includeArchived = false }: {
  target: TagTarget; categories: TagCategory[]; selected?: string[]; includeArchived?: boolean;
}) {
  if (!categories.length) return null;
  const name = tagFieldsName(target);
  return <fieldset className="grid gap-2 rounded-md border p-3 text-sm">
    <legend className="px-1 font-medium">{tagTargetLabels[target]} tags</legend>
    {categories.map((category) => {
      const values = category.values.filter((value) => includeArchived || !value.archivedAt || selected.includes(value.id));
      const label = `${category.name}${category.required && !includeArchived ? " (required)" : ""}`;
      if (!category.multiple && !includeArchived) return <label key={category.id} className="grid gap-1">
        <span>{label}</span>
        <select name={name} required={category.required} defaultValue={values.find((value) => selected.includes(value.id))?.id ?? ""}
          className="border-input bg-background h-9 rounded-md border px-2">
          <option value="">Choose a value</option>{values.map((value) => <option key={value.id} value={value.id}>{value.name}{value.archivedAt ? " (archived)" : ""}</option>)}
        </select>
      </label>;
      return <fieldset key={category.id} className="grid gap-1">
        <legend className="font-medium">{label}</legend>
        {values.length ? <div className="flex flex-wrap gap-x-4 gap-y-1">{values.map((value) => <label key={value.id} className="flex items-center gap-2">
          <input type="checkbox" name={name} value={value.id} defaultChecked={selected.includes(value.id)} />{value.name}{value.archivedAt ? " (archived)" : ""}
        </label>)}</div> : <p className="text-muted-foreground">No active values.</p>}
      </fieldset>;
    })}
  </fieldset>;
}

export function InitialTagFields({ target }: { target: TagTarget }) {
  const { businessId } = useCurrentBusiness();
  const [categories, setCategories] = useState<TagCategory[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    setCategories(undefined);
    setError("");
    if (!businessId) return;
    let active = true;
    getInitialTagCategoriesAction(target).then((result) => {
      if (active) { setCategories(result.data ?? undefined); setError(result.error ?? ""); }
    }).catch(() => { if (active) setError("Reporting tags could not be loaded. Refresh before saving required tags."); });
    return () => { active = false; };
  }, [target, businessId]);
  if (error) return <p role="alert" className="text-destructive text-sm">{error}</p>;
  if (!categories) return <p role="status" className="text-muted-foreground text-sm">Loading reporting tags…</p>;
  return <TagFields target={target} categories={categories} />;
}
