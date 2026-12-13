"use client";

import { useActionState, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { InitialTagFields } from "@/components/reporting-tag-fields";

export function PartyTypeAndTags() {
  const [role, setRole] = useState("CUSTOMER");
  return <>
    <label className="grid gap-1">Party type<select name="type" className="h-9 w-full rounded-md border bg-background px-2"
      value={role} onChange={(event) => setRole(event.target.value)}>
      <option value="CUSTOMER">Customer</option><option value="SUPPLIER">Supplier</option><option value="BOTH">Customer and supplier</option>
    </select></label>
    {role !== "SUPPLIER" && <InitialTagFields key="customer" target="CUSTOMER" />}
    {role !== "CUSTOMER" && <InitialTagFields key="vendor" target="VENDOR" />}
  </>;
}

export function PartyForms({ title, submit, action, children }: {
  title: string;
  submit: string;
  action: (previous: string, form: FormData) => Promise<string>;
  children: ReactNode;
}) {
  const [message, formAction, pending] = useActionState(action, "");
  return <form action={formAction} className="grid gap-3 rounded-lg border p-4">
    <h2 className="font-semibold">{title}</h2>
    <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">{children}</fieldset>
    {message && <p role="status">{message}</p>}
    <Button className="justify-self-start" disabled={pending}>{pending ? "Saving..." : submit}</Button>
  </form>;
}
