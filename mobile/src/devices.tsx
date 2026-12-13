import { useEffect, useRef, useState } from "react";
import { Alert, Platform, Text, View } from "react-native";
import * as Notifications from "expo-notifications";
import type { NativeDeviceView, NativeSession } from "../../lib/native/contracts";
import { ApiError, message, nativeRequest } from "./api";
import { Action, Feedback, Loading, Panel, styles } from "./ui";

export function Devices({ session, businessId, warehouseId, active, ended }: {
  session: NativeSession; businessId?: string; warehouseId?: string; active: boolean; ended: () => void;
}) {
  const [view, setView] = useState<NativeDeviceView>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const working = useRef(false);
  const projectId = process.env.EXPO_PUBLIC_EXPO_PROJECT_ID?.trim();

  useEffect(() => {
    if (!active) return;
    let mounted = true;
    const controller = new AbortController();
    nativeRequest<NativeDeviceView>("/devices", { token: session.token, controller }).then((result) => {
      if (mounted) { setView(result); setError(""); }
    }).catch((err) => {
      if (!mounted) return;
      if (err instanceof ApiError && err.status === 401) ended();
      else { setView(undefined); setError(message(err)); }
    });
    return () => { mounted = false; controller.abort(); };
  }, [active, session.token, revision, ended]);

  async function change(action: () => Promise<object>) {
    if (working.current || !active) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const body = await action();
      await nativeRequest("/devices", { token: session.token, body });
      setRevision((count) => count + 1);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) ended();
      else setError(err instanceof Error ? err.message : "Device settings could not be updated.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function enable() {
    if (!projectId || !businessId || !warehouseId) throw new Error("Select a warehouse and configure the Expo test project first.");
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("warehouse", {
        name: "Warehouse activity", importance: Notifications.AndroidImportance.DEFAULT,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      });
    }
    let permission = await Notifications.getPermissionsAsync();
    if (!permission.granted) permission = await Notifications.requestPermissionsAsync();
    if (!permission.granted) throw new Error("Notification permission was denied on this device.");
    const token = await Notifications.getExpoPushTokenAsync({ projectId });
    return { action: "enable-push", businessId, warehouseId, projectId, token: token.data };
  }

  return <>
    <Panel title="Device notifications">
      <Text style={styles.muted}>Shipment alerts use a generic preview. Open SEED to see details.</Text>
      {!view && !error ? <Loading /> : null}
      {view && <>
          <Feedback text={!view.notifications.available || !projectId ? "Push notifications are unavailable for this build."
            : view.notifications.enabled
              ? view.notifications.warehouseId === warehouseId && view.notifications.businessId === businessId
                ? "Notifications enabled for the selected warehouse." : "Notifications enabled for another warehouse."
              : view.notifications.registered ? "The previous registration is inactive." : "Notifications are off."} />
          <View style={styles.row}>
            {view.notifications.available && projectId && <Action label="Enable for selected warehouse" disabled={busy || !businessId || !warehouseId}
              onPress={() => void change(enable)} />}
            {(view.notifications.registered || view.notifications.enabled) && <Action label="Turn off notifications" disabled={busy}
              onPress={() => void change(async () => ({ action: "disable-push" }))} />}
          </View>
        </>}
      <Feedback text={error} error />
      <Action label="Refresh devices" onPress={() => setRevision((count) => count + 1)} disabled={busy} />
    </Panel>
    {view?.devices.map((row) => {
      const inactive = !!row.revokedAt || Date.parse(row.expiresAt) <= Date.now();
      return <Panel key={row.id} title={row.name + (row.current ? " · This device" : "")}>
        <Text style={styles.muted}>{row.revokedAt ? "Revoked" : inactive ? "Expired" : "Active"} · {row.platform}</Text>
        <Text style={styles.muted}>Expires {new Date(row.expiresAt).toLocaleString()}</Text>
        {!row.current && !inactive && <Action label="Revoke device" disabled={busy} onPress={() =>
          Alert.alert("Revoke device?", "This ends its SEED session and stops future warehouse alerts.",
            [{ text: "Cancel", style: "cancel" }, { text: "Revoke", style: "destructive",
              onPress: () => void change(async () => ({ action: "revoke", deviceId: row.id })) }])} />}
      </Panel>;
    })}
  </>;
}

