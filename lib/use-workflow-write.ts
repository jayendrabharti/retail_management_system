"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";

type Mutation = { error: string | null; applied: boolean };

export function useWorkflowWrite(refresh: () => void) {
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const attempts = useRef(new Map<string, string>());
  async function run<T extends object>(
    payload: T, action: (request: T & { operationId: string }) => Promise<Mutation>,
    success: string, onSuccess?: () => void,
  ) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    const key = JSON.stringify([success, payload]);
    try {
      let operationId = attempts.current.get(key) ?? crypto.randomUUID();
      let sessionKey: string | undefined;
      // A lost response can be retried after reloading the same tab. Only
      // the request fingerprint and random ID are saved in browser storage.
      try {
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
        sessionKey = "seed-workflow:" + Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
        operationId = sessionStorage.getItem(sessionKey) ?? operationId;
        sessionStorage.setItem(sessionKey, operationId);
      } catch { /* Private browsers may restrict storage. */ }
      attempts.current.set(key, operationId);
      const result = await action({ ...payload, operationId });
      if (result.error) {
        toast.error(result.error);
        return;
      }
      attempts.current.delete(key);
      try { if (sessionKey) sessionStorage.removeItem(sessionKey); } catch { /* Storage is optional. */ }
      toast.success(result.applied ? success : "This operation was already recorded.");
      onSuccess?.();
      refresh();
    } catch {
      toast.error("The request could not be confirmed. Retry with the same values.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return { pending, run };
}
