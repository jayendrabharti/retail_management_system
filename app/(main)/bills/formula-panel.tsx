"use client";

import { useEffect, useState, type FormEvent } from "react";
import { getSaleFormulaHistoryAction, payFormulaFeeAction, postFormulaFeeAction, previewFormulaFeeAction } from "@/actions/formulas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { feeMessages } from "@/lib/formulas/contracts";
import { useWorkflowWrite } from "@/lib/use-workflow-write";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

type Entries = NonNullable<Awaited<ReturnType<typeof getSaleFormulaHistoryAction>>["data"]>;
type Preview = NonNullable<Awaited<ReturnType<typeof previewFormulaFeeAction>>["data"]>;
type SaleScope = { businessId: string; warehouseId: string; saleId: string };

function FeeReceipt({ scope, entry, refresh }: { scope: SaleScope; entry: Entries[number]; refresh: () => void }) {
  const { run, pending } = useWorkflowWrite(refresh);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const amount = String(new FormData(form).get("feeAmount") ?? "").trim();
    void run({ ...scope, feeId: entry.id, amount }, payFormulaFeeAction, "Fee cash receipt recorded", () => form.reset());
  }
  return <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
    <label className="grid gap-1 font-medium">Fee cash payment
      <Input name="feeAmount" inputMode="decimal" required />
    </label>
    <Button size="sm" variant="outline" disabled={pending}>Record fee payment</Button>
  </form>;
}

export function SaleFormulaPanel({ warehouseId, saleId }: Omit<SaleScope, "businessId">) {
  const { businessId } = useCurrentBusiness();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Entries>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    if (!open || !businessId) return;
    let active = true;
    void getSaleFormulaHistoryAction({ businessId, warehouseId, saleId }).then((response) => {
      if (active) {
        setEntries(response.data ?? []);
        if (response.error) setError(response.error);
      }
    }).catch(() => { if (active) setError("The sale calculation history could not be loaded."); });
    return () => { active = false; };
  }, [businessId, warehouseId, saleId, revision, open]);

  if (!businessId) return null;
  const scope = { businessId, warehouseId, saleId };
  async function previewFee() {
    setBusy(true);
    setError("");
    setNotice("");
    setPreview(undefined);
    try {
      const response = await previewFormulaFeeAction(scope);
      if (response.data) setPreview(response.data);
      else setError(response.error ?? "The fee could not be calculated.");
    } catch { setError("The fee could not be calculated. Try again."); }
    finally { setBusy(false); }
  }
  async function confirmFee(current: Preview) {
    if (!current.quote) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await postFormulaFeeAction({ ...scope, token: current.quote.token, period: current.period });
      if (response.data) {
        setNotice(feeMessages[response.data.code]);
        setPreview(undefined);
        refresh();
      } else setError(response.error ?? "The fee could not be posted.");
    } catch { setError("The response could not be confirmed. Preview or retry to check whether the fee posted."); }
    finally { setBusy(false); }
  }

  return <details onToggle={(event) => setOpen(event.currentTarget.open)} className="rounded-md border p-3 text-sm">
    <summary className="cursor-pointer font-medium">Formula calculations and overdue fees</summary>
    {open && <div className="mt-3 grid gap-3">
      <div><Button size="sm" variant="outline" disabled={busy} onClick={() => void previewFee()}>Preview overdue fee</Button></div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {preview && <div className="grid gap-2 rounded-md bg-muted p-3">
        {preview.quote ? <>
          <p className="font-medium">{preview.currency} {preview.quote.amount} · {preview.period} · {preview.quote.name}, version {preview.quote.version}</p>
          <p>Unpaid principal {preview.quote.inputs.balance} · {preview.quote.inputs.daysOverdue} days overdue</p>
          <p>This adds a separate receivable charge. The invoice total and principal payment status stay as recorded.</p>
          <div><Button size="sm" disabled={busy} onClick={() => void confirmFee(preview)}>Post overdue fee</Button></div>
        </> : <p role="status">{feeMessages[preview.code]}</p>}
      </div>}
      {!entries && !error && <p role="status">Loading calculations…</p>}
      {entries?.length === 0 && <p>No formula calculations or fees recorded for this sale.</p>}
      {entries && <ul className="divide-y">{entries.map((entry) => <li key={entry.id} className="grid gap-2 py-2">
        <p>{entry.name} · Version {entry.version} · {entry.purpose === "DISCOUNT"
          ? "Original discount " + entry.amount + " · Current line discount " + entry.appliedDiscount
          : "Fee " + entry.amount + " · Period " + entry.period + " · Paid " + entry.paid + " · Fee balance " + entry.balance}</p>
        <details><summary>Calculation inputs</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(entry.inputs, null, 2)}</pre></details>
        {entry.purpose === "OVERDUE_FEE" && Number(entry.balance) > 0 && <FeeReceipt scope={scope} entry={entry} refresh={refresh} />}
      </li>)}</ul>}
    </div>}
  </details>;
}
