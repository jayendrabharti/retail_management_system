"use client";

import { useActionState, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { PortalFormResult } from "@/actions/customer-portal";

function noticeKey() {
  return "seed-portal-notice:" + window.location.pathname + window.location.search;
}

export function PortalNotice() {
  const [message, setMessage] = useState<string>();
  useEffect(() => {
    try {
      const key = noticeKey();
      setMessage(sessionStorage.getItem(key) ?? undefined);
      sessionStorage.removeItem(key);
    } catch { /* The fresh page is still available without browser storage. */ }
  }, []);
  return message ? <p className="text-sm text-muted-foreground" role="status">{message}</p> : null;
}

export function PortalForm({ action, label, children, outline = false, disabled = false }: {
  action: (state: PortalFormResult, form: FormData) => Promise<PortalFormResult>;
  label: string; children?: ReactNode; outline?: boolean; disabled?: boolean;
}) {
  const [state, submit, pending] = useActionState(action, {});
  // A document navigation fetches fresh scoped data even if an App Router refresh stalls.
  useEffect(() => {
    if (!state.refresh || !state.message) return;
    try {
      sessionStorage.setItem(noticeKey(), state.message);
    } catch { /* The completion notice is optional when browser storage is unavailable. */ }
    window.location.reload();
  }, [state]);

  return <>
    <form action={submit} className="flex min-w-0 flex-col items-start gap-2">
      {children}
      <Button type="submit" size="sm" variant={outline ? "outline" : "default"} disabled={pending || disabled}>
        {pending ? "Please wait…" : label}
      </Button>
      {state.error && <p className="text-sm text-destructive" role="alert">{state.error}</p>}
      {state.message && <p className="text-sm text-muted-foreground" role="status">{state.message}</p>}
      {state.url && <label className="grid w-full gap-1 text-sm">Invitation link
        <Input readOnly value={state.url} onFocus={(event) => event.target.select()} />
      </label>}
    </form>
    {state.invitationId && <PortalForm action={action} label="Revoke invitation" outline key={state.invitationId}>
      <input type="hidden" name="operation" value="revoke-invite" />
      <input type="hidden" name="record" value={state.invitationId} />
    </PortalForm>}
  </>;
}

