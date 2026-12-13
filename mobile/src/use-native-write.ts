import { useEffect, useRef, useState } from "react";
import type { NativeSession } from "../../lib/native/contracts";
import type { StationCommand } from "../../lib/staff-warehouse/contracts";
import { ApiError, message, nativeRequest, queryString } from "./api";
import { clearPending, fingerprint, loadPending, makeOperationId, savePending, type NativeScope, type PendingRef } from "./storage";

type Notice = { tone: "saving" | "error" | "retry" | "saved"; text: string };
type Outcome = { recorded: boolean; packageId: string | null; discarded?: true };
type Recovery = { scope: NativeScope; pending: PendingRef | null; notice: Notice; command?: StationCommand };
const earlier = "An earlier update is unconfirmed. Check it, re-enter the original values, or discard it if it did not save.";

function normalize(command: StationCommand) {
  if (command.change === "pick" || command.change === "deliver") {
    return { ...command, lines: [...command.lines].sort((left, right) => left.lineId.localeCompare(right.lineId)) };
  }
  return command;
}

export function useNativeWrite(
  session: NativeSession, scope: NativeScope | undefined, ended: () => void, refresh: () => void, openPackage: (id: string) => void,
) {
  const [busy, setBusy] = useState(false);
  const [recovery, setRecovery] = useState<Recovery>();
  const working = useRef(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (!scope) return;
    let current = true;
    loadPending(scope, session.deviceId).then((pending) => {
      if (current && pending && !working.current) setRecovery({ scope, pending, notice: { tone: "retry", text: earlier } });
    }).catch(() => {
      if (current && !working.current) setRecovery({ scope, pending: null,
        notice: { tone: "error", text: "Secure retry storage is unavailable." } });
    });
    return () => { current = false; };
  }, [scope, session.deviceId]);

  const current = recovery?.scope === scope ? recovery : undefined;

  async function run(update: (input: NativeScope) => Promise<void>) {
    if (!scope || working.current) return;
    working.current = true;
    setBusy(true);
    try { await update(scope); }
    finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
  }

  function show(input: NativeScope, notice: Notice, pending: PendingRef | null = null, command?: StationCommand) {
    if (alive.current) setRecovery({ scope: input, pending, notice, command });
  }

  async function finish(input: NativeScope, notice: Notice, packageId?: string | null) {
    try { await clearPending(input, session.deviceId); }
    catch {
      if (alive.current) {
        const text = notice.text + " Secure storage still holds the reference. Check request status before another update.";
        setRecovery((value) => value?.scope === input ? { ...value, notice: { tone: "error", text } } : value);
      }
      return;
    }
    if (!alive.current) return;
    show(input, notice);
    if (packageId) openPackage(packageId);
    else refresh();
  }

  function send(raw: StationCommand) {
    return run(async (input) => {
      const command = normalize(raw);
      let pending: PendingRef;
      try {
        const prior = await loadPending(input, session.deviceId);
        const payload = await fingerprint(command);
        if (prior && prior.fingerprint !== payload) {
          show(input, { tone: "retry", text: earlier }, prior, current?.command);
          return;
        }
        pending = prior ?? { fingerprint: payload, operationId: makeOperationId() };
        await savePending(input, pending);
      } catch {
        show(input, { tone: "error", text: "Secure retry storage is unavailable. No update was sent." }, current?.pending, current?.command);
        return;
      }
      if (!alive.current) return;
      show(input, { tone: "saving", text: "Saving warehouse update…" }, pending, command);
      try {
        const result = await nativeRequest<{ id: string; applied: boolean }>("/warehouse", {
          token: session.token, body: { ...input, command, operationId: pending.operationId },
        });
        await finish(input, { tone: "saved", text: result.applied ? "Warehouse update saved." : "This update was already recorded." },
          command.change === "pick" ? result.id : null);
      } catch (error) {
        if (!alive.current) return;
        if (error instanceof ApiError && error.status === 401) { ended(); return; }
        if (error instanceof ApiError && [400, 422].includes(error.status)) {
          await finish(input, { tone: "error", text: error.message });
          return;
        }
        show(input, { tone: "retry", text: message(error) + " Check the request status before starting a new update." }, pending, command);
        refresh();
      }
    });
  }

  function reconcile(discard: boolean) {
    const pending = current?.pending;
    if (!pending) return;
    return run(async (input) => {
      const lookup = { businessId: input.businessId, warehouse: input.warehouseId, context: input.context, operation: pending.operationId };
      try {
        const outcome = discard
          ? await nativeRequest<Outcome>("/warehouse", { token: session.token, body: { ...lookup, action: "discard" } })
          : await nativeRequest<Outcome>("/warehouse?" + queryString(lookup), { token: session.token });
        if (outcome.recorded) {
          await finish(input, { tone: "saved", text: "The earlier update was already recorded." }, outcome.packageId);
        } else if (outcome.discarded) {
          await finish(input, { tone: "saved", text: "The earlier request was discarded." });
        } else show(input, { tone: "retry", text: earlier }, pending, current.command);
      } catch (error) {
        if (!alive.current) return;
        if (error instanceof ApiError && error.status === 401) ended();
        else show(input, { tone: "error", text: message(error) }, pending, current.command);
      }
    });
  }

  return {
    busy, notice: current?.notice, unconfirmed: !!current?.pending, canRetry: !!current?.command,
    send, check: () => reconcile(false), discard: () => reconcile(true),
    retry: () => { if (current?.command) void send(current.command); },
  };
}
