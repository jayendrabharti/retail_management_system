"use client";

import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

export function CatalogForm({ action, label, children }: {
  action: (data: FormData) => Promise<string | null>; label: string; children: ReactNode;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setError(undefined);
    start(async () => {
      try {
        const result = await action(fields);
        if (result) setError(result);
        else window.location.reload();
      } catch {
        setError("The catalog could not be saved. Refresh and check before trying again.");
      }
    });
  }

  return <form onSubmit={submit} className="grid gap-3">
    {children}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <Button type="submit" className="justify-self-start" disabled={pending}>{pending ? "Saving…" : label}</Button>
  </form>;
}
