import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import type { NativeSession } from "../../lib/native/contracts";
import { nativeOrigin } from "./api";

const storageOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY, keychainService: "seed.staff" };
const keys = { installation: "installation.v1", session: "session.v1", operation: "operation.v1" };
export type NativeScope = { businessId: string; warehouseId: string; context: string };
export type PendingRef = { fingerprint: string; operationId: string };
type LegacyRef = PendingRef & { deviceId: string; scope: string };

async function read<T>(key: string): Promise<T | null> {
  const value = await SecureStore.getItemAsync(key, storageOptions);
  if (!value) return null;
  try { return JSON.parse(value) as T; } catch {
    await SecureStore.deleteItemAsync(key, storageOptions);
    return null;
  }
}
const put = (key: string, value: unknown) => SecureStore.setItemAsync(key, JSON.stringify(value), storageOptions);
const remove = (key: string) => SecureStore.deleteItemAsync(key, storageOptions);
let pendingOperations: Promise<void> = Promise.resolve();
function serializePending<T>(work: () => Promise<T>) {
  const result = pendingOperations.then(work);
  pendingOperations = result.then(() => undefined, () => undefined);
  return result;
}

export async function installationId() {
  const prior = await read<string>(keys.installation);
  if (prior) return prior;
  const id = Crypto.randomUUID();
  await put(keys.installation, id);
  return id;
}

export const loadSession = () => read<NativeSession>(keys.session);
export const saveSession = (session: NativeSession) => put(keys.session, session);
export const clearSession = () => remove(keys.session);
export const makeOperationId = () => Crypto.randomUUID();
export const fingerprint = (value: unknown) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify(value));

async function operationKey(scope: NativeScope) {
  // The server's context identifies the signed-in staff member within this business.
  return "operation.v2." + await fingerprint([nativeOrigin(), scope]);
}

async function legacyPending(scope: NativeScope, deviceId: string) {
  const prior = await read<LegacyRef>(keys.operation);
  return prior?.deviceId === deviceId && prior.scope === await fingerprint(scope) ? prior : null;
}

export const loadPending = (scope: NativeScope, deviceId: string) => serializePending(async () =>
  await read<PendingRef>(await operationKey(scope)) ?? await legacyPending(scope, deviceId));
export const savePending = (scope: NativeScope, value: PendingRef) => serializePending(async () =>
  put(await operationKey(scope), value));
export const clearPending = (scope: NativeScope, deviceId: string) => serializePending(async () => {
  if (await legacyPending(scope, deviceId)) await remove(keys.operation);
  await remove(await operationKey(scope));
});

