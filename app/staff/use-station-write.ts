"use client";

import { useRef, useState } from "react";
import { stationCommand, type StationCommand } from "@/lib/staff-warehouse/contracts";
import { stationJournalKey } from "@/lib/warehouse-browser-state";

const endpoint = "/api/staff/warehouse";
type Journal = { context: string; scope: string; fingerprint: string; id: string };
type Request = { warehouseId: string; context: string; operationId: string; command: StationCommand };
type Feedback = { type: "pending" | "saved" | "error" | "retry"; text: string };
type Selection = { warehouseId: string; context: string };

async function fingerprint(value: unknown) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readJournal(): Journal | null {
  try {
    const row = JSON.parse(sessionStorage.getItem(stationJournalKey) ?? "null");
    return row && typeof row.context === "string" && typeof row.scope === "string" &&
      typeof row.fingerprint === "string" && typeof row.id === "string" ? row : null;
  } catch { return null; }
}

function storeJournal(value: Journal | null) {
  try {
    if (value) sessionStorage.setItem(stationJournalKey, JSON.stringify(value));
    else sessionStorage.removeItem(stationJournalKey);
  } catch { /* The current view still keeps the operation ID in memory. */ }
}

export function useStationWrite(refresh: () => void, openPackage: (id: string) => void, accessLost: () => void) {
  const working = useRef(false);
  const request = useRef<Request | null>(null);
  const revision = useRef(0);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [pending, setPending] = useState(false);
  const [journalState, setJournalState] = useState<{ canRetry: boolean } | null>(null);
  const journalRef = useRef<Journal | null>(null);

  function setJournal(row: Journal | null) {
    journalRef.current = row;
    storeJournal(row);
    setJournalState(row ? { canRetry: request.current !== null } : null);
  }

  function invalidate() {
    revision.current++;
    request.current = null;
    working.current = false;
    setJournal(null);
    setFeedback(null);
    setPending(false);
  }

  async function restore(context: string | null, permittedWarehouses: string[], selectedWarehouse: string | null) {
    if (working.current || journalRef.current) return;
    const stored = readJournal();
    if (!stored || !crypto.subtle) return;
    const version = revision.current;
    if (stored.context !== context) { setJournal(null); return; }
    const scopes = await Promise.all(permittedWarehouses.map((warehouseId) => fingerprint({ context, warehouseId })));
    if (version !== revision.current || working.current || journalRef.current || stored.id !== readJournal()?.id) return;
    const index = scopes.indexOf(stored.scope);
    if (index < 0) { setJournal(null); return; }
    if (permittedWarehouses[index] !== selectedWarehouse) return;
    journalRef.current = stored;
    setJournalState({ canRetry: false });
    setFeedback({ type: "retry", text: "A previous request was unconfirmed. Check its status or re-enter the same values to retry." });
  }

  function complete(id: string | null, pick: boolean, applied: boolean) {
    request.current = null;
    setJournal(null);
    setFeedback({ type: "saved", text: applied ? "Warehouse update saved." : "This request was already recorded." });
    if (id && pick) openPackage(id);
    else refresh();
  }

  async function send(selection: Selection, command: StationCommand) {
    if (working.current) return;
    if (!navigator.onLine) {
      setFeedback({ type: "error", text: "You’re offline. Reconnect to send this request." });
      return;
    }
    if (!crypto.subtle || !crypto.randomUUID) {
      setFeedback({ type: "error", text: "Open SEED over HTTPS to save warehouse updates." });
      return;
    }
    const validated = stationCommand.safeParse(command);
    if (!validated.success) {
      setFeedback({ type: "error", text: validated.error.issues[0].message });
      return;
    }
    working.current = true;
    setPending(true);
    const version = revision.current;
    try {
      const scope = await fingerprint(selection);
      const payload = await fingerprint(validated.data);
      if (version !== revision.current) return;
      const previous = journalRef.current ?? readJournal();
      if (previous && previous.scope !== scope) {
        setFeedback({ type: "error", text: "An earlier request belongs to another warehouse. Return there to check it first." });
        return;
      }
      if (previous?.scope === scope && previous.fingerprint !== payload) {
        setFeedback({ type: "retry", text: "Check the previous request or retry with its original values before making another update." });
        return;
      }
      const operationId = previous?.scope === scope ? previous.id : crypto.randomUUID();
      const next = { ...selection, operationId, command: validated.data };
      request.current = next;
      setJournal({ context: selection.context, scope, fingerprint: payload, id: operationId });
      setFeedback({ type: "pending", text: "Sending warehouse update…" });
      const response = await fetch(endpoint, {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next), signal: AbortSignal.timeout(18000),
      });
      const result = await response.json();
      if (version !== revision.current) return;
      if (response.ok) {
        complete(result.id, command.change === "pick", result.applied);
      } else if (response.status === 400 || response.status === 422) {
        request.current = null;
        setJournal(null);
        setFeedback({ type: "error", text: result.error });
        refresh();
      } else if (response.status === 403 || response.status === 401 || response.status === 409) {
        invalidate();
        accessLost();
      } else {
        setFeedback({ type: "retry", text: "The update wasn’t confirmed. Check its status or retry the same request." });
      }
    } catch {
      if (version === revision.current) setFeedback({ type: "retry", text: "The update wasn’t confirmed. Reconnect, then check its status or retry the same request." });
    } finally {
      if (version === revision.current) {
        working.current = false;
        setPending(false);
      }
    }
  }

  async function check(selection: Selection) {
    const stored = journalRef.current;
    if (!stored || working.current || !navigator.onLine) return;
    working.current = true;
    setPending(true);
    const version = revision.current;
    try {
      if (stored.scope !== await fingerprint(selection) || version !== revision.current) return;
      const response = await fetch(endpoint + "?" + new URLSearchParams({
        warehouse: selection.warehouseId, context: selection.context, operation: stored.id,
      }), { cache: "no-store", signal: AbortSignal.timeout(18000) });
      const result = await response.json();
      if (version !== revision.current) return;
      if (response.status === 403 || response.status === 401 || response.status === 409) {
        invalidate();
        accessLost();
      } else if (response.ok && result.recorded) {
        complete(result.packageId, true, false);
      } else {
        setFeedback({ type: "retry", text: response.ok
          ? "There is no confirmation yet. Retry with the original values."
          : "The request status could not be checked. Try again." });
      }
    } catch {
      if (version === revision.current) setFeedback({ type: "retry", text: "The request status could not be checked. Try again." });
    } finally {
      if (version === revision.current) {
        working.current = false;
        setPending(false);
      }
    }
  }

  function retry() {
    if (request.current) {
      const { command, context, warehouseId } = request.current;
      void send({ context, warehouseId }, command);
    }
  }

  function leaveWarehouse() {
    revision.current++;
    working.current = false;
    request.current = null;
    journalRef.current = null;
    setJournalState(null);
    setFeedback(null);
    setPending(false);
  }

  return { pending, feedback, unconfirmed: journalState !== null, canRetry: journalState?.canRetry ?? false,
    send, check, retry, restore, invalidate, leaveWarehouse };
}

