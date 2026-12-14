"use client";

import { useRef, type FormEvent } from "react";
import { createReportingTagCategoryAction, editReportingTagCategoryAction, saveReportingTagValueAction } from "@/actions/reporting-tags";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { tagTargetLabels, type TagCategory, type TagTarget } from "@/lib/reporting-tags";
import { useWorkflowWrite } from "@/lib/use-workflow-write";
import { Field, fieldText, TagPanel, type TagContext } from "./tag-controls";

const outcome = (result: { data: { applied: boolean } | null; error: string | null }) => ({ applied: !!result.data?.applied, error: result.error });

function NewCategory({ context, refresh }: { context: TagContext; refresh: () => void }) {
  const id = useRef<string | undefined>(undefined);
  const { pending, run } = useWorkflowWrite(refresh);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    id.current ??= crypto.randomUUID();
    void run({ id: id.current, name: fieldText(values, "category"), multiple: values.has("multiple"), targets: values.getAll("target") as TagTarget[] },
      async (request) => outcome(await createReportingTagCategoryAction(request)), "Tag category created", () => { form.reset(); id.current = undefined; });
  }
  return <TagPanel title="New tag category"><form onSubmit={submit} className="grid gap-3">
    <Field title="Category name"><Input name="category" maxLength={80} required placeholder="Region" /></Field>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="multiple" /> Allow multiple values</label>
    <fieldset className="grid gap-2"><legend className="text-sm font-medium">Applies to</legend>
      <div className="grid gap-1 sm:grid-cols-3">{context.targets.map((target) => <label className="flex items-center gap-2 text-sm" key={target}>
        <input type="checkbox" name="target" value={target} />{tagTargetLabels[target]}
      </label>)}</div>
    </fieldset>
    <Button disabled={pending} className="justify-self-start">Create category</Button>
  </form></TagPanel>;
}

function ValueEditor({ category, value, refresh }: { category: TagCategory; value?: TagCategory["values"][number]; refresh: () => void }) {
  const id = useRef<string | undefined>(undefined);
  const { pending, run } = useWorkflowWrite(refresh);
  const save = (name: string, archived: boolean, onSuccess?: () => void) => {
    id.current ??= crypto.randomUUID();
    return run({ id: value?.id ?? id.current, categoryId: category.id, name, archived, version: value?.version },
      async (request) => outcome(await saveReportingTagValueAction(request)), value ? "Tag value updated" : "Tag value added", onSuccess);
  };
  return <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
    event.preventDefault();
    const form = event.currentTarget;
    void save(fieldText(new FormData(form), "value"), !!value?.archivedAt, () => {
      if (!value) { id.current = undefined; form.reset(); }
    });
  }}>
    <Field title={value ? `Value name${value.archivedAt ? " (archived)" : ""}` : `New ${category.name} value`}>
      <Input name="value" maxLength={80} required defaultValue={value?.name} />
    </Field>
    <Button size="sm" type="submit" variant={value ? "outline" : "default"} disabled={pending}>{value ? "Save value" : "Add value"}</Button>
    {value && <Button size="sm" type="button" variant="ghost" disabled={pending} onClick={() => void save(value.name, !value.archivedAt)}>
      {value.archivedAt ? "Restore" : "Archive"}
    </Button>}
  </form>;
}

function CategoryEditor({ category, refresh }: { category: TagCategory; refresh: () => void }) {
  const { pending, run } = useWorkflowWrite(refresh);
  return <TagPanel title={category.name}>
    <p className="text-muted-foreground text-sm">{category.multiple ? "Multiple values" : "One value"} · {category.targets.map((target) => tagTargetLabels[target]).join(", ")}</p>
    <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void run({ id: category.id, version: category.version, name: fieldText(form, "category"), required: form.has("required") },
        async (request) => outcome(await editReportingTagCategoryAction(request)), "Tag category updated");
    }}>
      <Field title="Category name"><Input name="category" required maxLength={80} defaultValue={category.name} /></Field>
      <label className="flex h-9 items-center gap-2 text-sm"><input name="required" type="checkbox" defaultChecked={category.required} /> Required</label>
      <Button size="sm" variant="outline" disabled={pending}>Save category</Button>
    </form>
    <div className="grid gap-2 border-t pt-2">
      {category.values.map((value) => <ValueEditor key={`${value.id}:${value.version}`} category={category} value={value} refresh={refresh} />)}
      <ValueEditor category={category} refresh={refresh} />
    </div>
  </TagPanel>;
}

export function TagManagement({ context, refresh }: { context: TagContext; refresh: () => void }) {
  return <div className="grid gap-4">
    <NewCategory context={context} refresh={refresh} />
    {context.categories.length ? <div className="grid items-start gap-4 lg:grid-cols-2">
      {context.categories.map((category) => <CategoryEditor key={`${category.id}:${category.version}`} category={category} refresh={refresh} />)}
    </div> : <p className="text-muted-foreground text-sm">No reporting categories yet.</p>}
  </div>;
}
