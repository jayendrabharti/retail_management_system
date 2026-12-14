import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, KeyboardAvoidingView, Platform, ScrollView, StatusBar, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import * as Notifications from "expo-notifications";
import type { NativeSession } from "../../lib/native/contracts";
import type { StationCommand, StationState } from "../../lib/staff-warehouse/contracts";
import { ApiError, message, nativeRequest, queryString } from "./api";
import { Devices } from "./devices";
import { clearSession, installationId, loadSession, saveSession } from "./storage";
import { Action, Feedback, Field, Loading, Panel, styles } from "./ui";
import { useNativeWrite } from "./use-native-write";
import { Inventory, OrderList, PackageDetail, PickOrder, ShipmentList } from "./warehouse-views";

Notifications.setNotificationHandler({ handleNotification: async () => ({
  shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false,
}) });

const tabs = [
  { id: "inventory", title: "Inventory" }, { id: "orders", title: "Orders" },
  { id: "shipments", title: "Shipments" }, { id: "devices", title: "Devices" },
] as const;
type Tab = typeof tabs[number]["id"];
type Status = "checking" | "connected" | "offline" | "denied" | "missing";

function Login({ notice, signedIn }: { notice?: string; signedIn: (value: NativeSession) => void }) {
  const [phone, setPhone] = useState("+91");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const gate = useRef(false);

  async function submit() {
    if (gate.current) return;
    const address = phone.trim();
    if (!/^\+[1-9]\d{7,14}$/.test(address)) { setError("Enter your phone number with its country code."); return; }
    if (sent && !/^\d{6}$/.test(code)) { setError("Enter the six-digit verification code."); return; }
    gate.current = true;
    setBusy(true);
    setError("");
    try {
      if (!sent) {
        await nativeRequest("/auth", { body: { step: "send", phone: address } });
        setSent(true);
        return;
      }
      const platform = Platform.OS === "ios" ? "ios" : "android";
      const session = await nativeRequest<NativeSession>("/auth", { body: {
        step: "verify", phone: address, code, installationId: await installationId(), platform,
        name: platform === "ios" ? "SEED iOS installation" : "SEED Android installation",
      } });
      try { await saveSession(session); }
      catch {
        await nativeRequest("/devices", { token: session.token, body: { action: "revoke", deviceId: session.deviceId } }).catch(() => undefined);
        throw new Error("The device could not securely save your session.");
      }
      signedIn(session);
    } catch (err) { setError(err instanceof Error ? err.message : "Sign-in is unavailable."); }
    finally { gate.current = false; setBusy(false); }
  }

  return <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <Text accessibilityRole="header" style={styles.heading}>SEED Warehouse</Text>
      <Feedback text={notice} />
      <Panel title="Staff sign-in">
        <Field label="Phone with country code" value={phone} onChangeText={setPhone} keyboardType="phone-pad"
          autoComplete="tel" maxLength={16} editable={!busy && !sent} />
        {sent && <>
          <Text style={styles.muted}>Enter the SMS code for your staff account.</Text>
          <Field label="Verification code" keyboardType="number-pad" textContentType="oneTimeCode"
            value={code} onChangeText={setCode} maxLength={6} editable={!busy} onSubmitEditing={() => void submit()} />
        </>}
        <Feedback text={error} error />
        <Action label={busy ? "Please wait…" : sent ? "Verify and sign in" : "Send verification code"}
          primary disabled={busy} onPress={() => void submit()} />
        {sent && <Action label="Change phone or request a new code" disabled={busy} onPress={() => {
          setCode(""); setSent(false); setError("");
        }} />}
      </Panel>
    </ScrollView>
  </KeyboardAvoidingView>;
}

function Warehouse({ session, ended, localSignOut }: { session: NativeSession; ended: () => void; localSignOut: (notice?: string) => void }) {
  const [business, setBusiness] = useState("");
  const [warehouse, setWarehouse] = useState("");
  const [tab, setTab] = useState<Tab>("inventory");
  const [order, setOrder] = useState("");
  const [parcel, setParcel] = useState("");
  const [term, setTerm] = useState("");
  const [code, setCode] = useState("");
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const [serial, refreshKey] = useState(0);
  const [active, setActive] = useState(AppState.currentState !== "background");
  const [status, setStatus] = useState<Status>("checking");
  const [lastRead, setLastRead] = useState("");
  const [error, setError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const [record, setRecord] = useState<{ key: string; state: StationState }>();
  const refresh = () => { setStatus("checking"); refreshKey((key) => key + 1); };

  function openPackage(id: string) { setTab("shipments"); setParcel(id); setFilter(""); setPage(1); refresh(); }
  function openOrder(id: string) { setTab("orders"); setOrder(id); setFilter(""); setPage(1); }

  const settled = record?.state;
  const context = settled?.businessId === business && settled.warehouse === warehouse ? settled.context : undefined;
  const scope = useMemo(() => context ? { businessId: business, warehouseId: warehouse, context } : undefined,
    [business, warehouse, context]);
  const write = useNativeWrite(session, scope, ended, refresh, openPackage);

  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "inactive") return;
      setActive(state === "active");
      setStatus("checking");
    });
    const receive = Notifications.addNotificationReceivedListener(() => refreshKey((key) => key + 1));
    const opened = Notifications.addNotificationResponseReceivedListener(() => refreshKey((key) => key + 1));
    return () => { listener.remove(); receive.remove(); opened.remove(); };
  }, []);

  const dataTab = tab === "devices" ? "inventory" : tab;
  const path = "/warehouse?" + queryString({
    tab: dataTab, businessId: business, warehouse: tab === "devices" ? undefined : warehouse, page,
    order: dataTab === "orders" ? order : undefined,
    number: dataTab === "orders" ? filter : undefined,
    package: dataTab === "shipments" ? parcel : undefined,
    tracking: dataTab === "shipments" ? filter : undefined,
    q: dataTab === "inventory" ? term : undefined, code: dataTab === "inventory" ? code : undefined,
  });

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let reading: AbortController | null = null;
    const load = async () => {
      if (reading) return;
      reading = new AbortController();
      try {
        const state = await nativeRequest<StationState>(path, { token: session.token, controller: reading });
        if (stopped) return;
        setRecord({ key: path, state });
        setStatus("connected");
        setLastRead(state.asOf);
        setError("");
      } catch (err) {
        if (stopped) return;
        if (err instanceof ApiError && err.status === 401) { ended(); return; }
        const denied = err instanceof ApiError && [403, 409].includes(err.status);
        if (denied) {
          setRecord(undefined);
          setStatus("denied");
        } else if (err instanceof ApiError && err.status === 404) {
          setStatus("missing");
        } else setStatus("offline");
        setError(message(err));
      } finally { reading = null; }
    };
    void load();
    const timer = setInterval(() => void load(), 15000);
    return () => { stopped = true; clearInterval(timer); reading?.abort(); };
  }, [path, active, serial, session.token, ended]);

  const state = active && status === "connected" ? record?.state : undefined;
  const visible = record?.key === path ? state?.content : undefined;
  const options = state?.businessId === business ? state?.warehouses ?? [] : [];
  const canPack = !!scope && !!visible && options.some((row) => row.id === warehouse && row.canPack);
  function save(command: StationCommand) {
    if (canPack) void write.send(command);
  }

  function selectWarehouse(id: string) {
    setWarehouse(id);
    setParcel(""); setOrder(""); setFilter(""); setCode(""); setTerm(""); setPage(1);
  }
  function selectBusiness(id: string) {
    setBusiness(id); selectWarehouse("");
  }
  function selectTab(next: Tab) {
    setTab(next); setParcel(""); setOrder(""); setFilter(""); setPage(1);
  }

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await nativeRequest("/devices", { token: session.token, body: { action: "revoke", deviceId: session.deviceId } });
      localSignOut();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) localSignOut();
      else Alert.alert("The server could not confirm sign-out", "To revoke this session online, reconnect or use another signed-in device.",
        [{ text: "Keep session", style: "cancel" }, { text: "Sign out locally", style: "destructive",
          onPress: () => localSignOut("Local session cleared. Revoke the old device session from another signed-in device if needed.") }]);
    } finally { setSigningOut(false); }
  }

  function discardPending() {
    Alert.alert("Discard the earlier request?", "If it already saved, SEED will open the package. Otherwise this closes the request before a delayed retry can save it.",
      [{ text: "Cancel", style: "cancel" }, { text: "Discard request", style: "destructive", onPress: () => void write.discard() }]);
  }

  return <>
    <View style={styles.header}>
      <Text accessibilityRole="header" style={styles.heading}>Warehouse staff</Text>
      <Text accessibilityLiveRegion="polite" style={styles.muted}>
        {status === "connected" ? "Connected" : status === "checking" ? "Checking connection" :
          status === "denied" ? "Access check required" : status === "missing" ? "Record unavailable" : "Connection unavailable"}
        {lastRead ? " · Updated " + new Date(lastRead).toLocaleTimeString() : ""}
      </Text>
      <View style={styles.row}>
        <Action label="Refresh" onPress={refresh} disabled={!active} />
        <Action label={signingOut ? "Signing out…" : "Sign out"} onPress={() => void signOut()} disabled={signingOut || write.busy} />
      </View>
    </View>
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Feedback text={error} error />
        {write.notice && <Panel>
          <Feedback text={write.notice.text} error={write.notice.tone === "error"} />
          {write.unconfirmed && <View style={styles.row}>
            {write.canRetry && <Action label="Retry same request" disabled={!canPack || write.busy} onPress={write.retry} />}
            <Action label="Check request status" disabled={!canPack || write.busy} onPress={() => void write.check()} />
            <Action label="Discard unconfirmed request" disabled={!canPack || write.busy} onPress={discardPending} />
          </View>}
        </Panel>}
        {status === "checking" && <Loading label="Checking warehouse access…" />}
        {status === "denied" && <Action label="Choose another business or warehouse" onPress={() => {
          selectBusiness(""); setTab("inventory"); setStatus("checking"); refresh();
        }} />}
        {status === "missing" && <Action label={tab === "orders" ? "Back to orders" : "Back to shipments"} onPress={() => {
          setOrder(""); setParcel(""); refresh();
        }} />}
        {status === "offline" && <Feedback text="Reconnect to view warehouse data or retry an update." />}
        {state && <>
          {state.businesses.length === 0 && <Feedback text="This account has no active business membership." />}
          {!!state.businesses.length && <Panel title="Business">
            {state.businesses.map((row) => <Action key={row.id} label={row.name} primary={row.id === business}
              onPress={() => selectBusiness(row.id)} disabled={write.busy} />)}
          </Panel>}
          {!!business && state.businessId === business && <Panel title="Warehouse">
            {!options.length && <Feedback text="You have no warehouse grants for this business." />}
            {options.map((row) => <Action key={row.id} label={row.name + " (" + row.code + ")"} primary={row.id === warehouse}
              onPress={() => selectWarehouse(row.id)} disabled={write.busy} />)}
          </Panel>}
          {tab !== "devices" && !!warehouse && !visible && <Loading label="Loading warehouse data…" />}
          {tab !== "devices" && !!scope && <>
            {tab === "inventory" && <Inventory content={visible?.tab === "inventory" ? visible : null} active={active}
              search={(value) => { setTerm(value); setCode(""); setPage(1); }}
              scan={(value) => { setCode(value); setTerm(""); setPage(1); }} />}
            {visible?.tab === "orders" && (visible.order ?
              <PickOrder key={visible.order.id} order={visible.order} active={active} allow={canPack}
                busy={write.busy} save={save} back={() => setOrder("")} openPackage={openPackage} /> :
              <OrderList content={visible} filter={(value) => { setFilter(value); setPage(1); }} open={openOrder} />)}
            {visible?.tab === "shipments" && (visible.parcel ?
              <PackageDetail key={visible.parcel.id + ":" + visible.parcel.status + ":" + visible.parcel.items.map((row) => row.delivered).join(",")}
                parcel={visible.parcel} busy={write.busy} allow={canPack} save={save} back={() => setParcel("")} openOrder={openOrder} /> :
              <ShipmentList content={visible} filter={(value) => { setFilter(value); setPage(1); }} open={openPackage} />)}
            {visible && !order && !parcel && (page > 1 || visible.more) && <View style={styles.row}>
              <Action label="Previous page" disabled={page <= 1} onPress={() => setPage(page - 1)} />
              <Text style={styles.muted}>Page {page}</Text>
              <Action label="Next page" disabled={!visible.more || page >= 1000} onPress={() => setPage(page + 1)} />
            </View>}
            {!canPack && <Feedback text="View access. Picking, packing and shipment updates require Pack access." />}
          </>}
        </>}
        {tab === "devices" && <Devices session={session} businessId={business}
          warehouseId={options.some((row) => row.id === warehouse) ? warehouse : undefined} active={active} ended={ended} />}
      </ScrollView>
    </KeyboardAvoidingView>
    <View style={styles.tabs}>
      {tabs.map((item) => <Action key={item.id} label={item.title} tab primary={tab === item.id}
        disabled={write.busy} onPress={() => selectTab(item.id)} />)}
    </View>
  </>;
}

export default function App() {
  const [session, setSession] = useState<NativeSession | null | undefined>();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let mounted = true;
    loadSession().then((stored) => { if (mounted) setSession(stored); }).catch(() => {
      if (mounted) { setNotice("Secure session storage is unavailable."); setSession(null); }
    });
    return () => { mounted = false; };
  }, []);

  const localSignOut = useCallback((text = "") => {
    setSession(null);
    setNotice(text);
    void clearSession().catch(() => setNotice("Secure storage could not be cleared. Sign in again after checking device settings."));
  }, []);
  const ended = useCallback(() => localSignOut("This device session expired or was revoked. Sign in again."), [localSignOut]);

  return <SafeAreaProvider>
    <StatusBar barStyle="light-content" />
    <SafeAreaView style={styles.screen}>
      {session === undefined ? <View style={styles.scroll}><Loading label="Checking this device…" /></View>
        : session ? <Warehouse key={session.deviceId} session={session} ended={ended} localSignOut={localSignOut} />
        : <Login notice={notice} signedIn={(value) => { setNotice(""); setSession(value); }} />}
    </SafeAreaView>
  </SafeAreaProvider>;
}

