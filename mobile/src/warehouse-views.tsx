import { Fragment, useState } from "react";
import { Text, View } from "react-native";
import type { StationCommand, StationContent, StationLine, StationPackage } from "../../lib/staff-warehouse/contracts";
import { Action, Feedback, Field, Panel, styles } from "./ui";
import { ScanField } from "./scan";

const labels: Record<StationPackage["status"], string> = {
  DRAFT: "Draft", PACKED: "Packed", SHIPPED: "Shipped", DELIVERED: "Delivered", CANCELLED: "Cancelled",
};
const unclaimed = (line: StationLine) => Math.max(0, line.allocated - line.claimed);

function today() {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
}

export function Inventory({ content, search, scan, active }: {
  content: Extract<StationContent, { tab: "inventory" }> | null; search: (text: string) => void;
  scan: (code: string) => void; active: boolean;
}) {
  const [text, setText] = useState("");
  return <>
    <Panel title="Warehouse inventory">
      <Field label="Search products" placeholder="Name, SKU or barcode" value={text} onChangeText={setText}
        maxLength={100} returnKeyType="search" onSubmitEditing={() => search(text.trim())} />
      <View style={styles.row}><Action label="Search" onPress={() => search(text.trim())} />
        <Action label="Clear" onPress={() => { setText(""); search(""); }} /></View>
      <ScanField active={active} onCode={(code) => { setText(code); scan(code); }} />
    </Panel>
    {content?.rows.map(({ id, product, quantity, reservedQty, availableQty }) => <Panel key={id} title={product.name}>
      <Text style={styles.muted}>{product.sku}{product.barcode ? " · " + product.barcode : ""}</Text>
      <Text style={styles.body}>On hand {quantity} · Reserved {reservedQty} · Available {availableQty}</Text>
    </Panel>)}
    {content && content.rows.length === 0 && <Feedback text="No products match this warehouse search." />}
  </>;
}

export function OrderList({ content, filter, open }: {
  content: Extract<StationContent, { tab: "orders" }> | null; filter: (number: string) => void; open: (id: string) => void;
}) {
  const [number, setNumber] = useState("");
  const [error, setError] = useState("");
  function submit() {
    const value = number.trim();
    if (value && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2147483647)) {
      setError("Enter a valid order number.");
      return;
    }
    setError("");
    filter(value);
  }
  return <>
    <Panel title="Warehouse orders">
      <Field label="Order number" keyboardType="number-pad" value={number} onChangeText={setNumber} maxLength={10} />
      <Action label="Find order" onPress={submit} />
      <Feedback text={error} error />
    </Panel>
    {content?.rows.map((order) => <Panel key={order.id} title={"Order #" + order.number}>
      {order.promisedOn && <Text style={styles.muted}>Promised {order.promisedOn}</Text>}
      <Action label={"Open order #" + order.number} onPress={() => open(order.id)} />
    </Panel>)}
    {content && content.rows.length === 0 && <Feedback text="No orders match this warehouse search." />}
  </>;
}

export function PickOrder({ order, active, allow, busy, save, back, openPackage }: {
  order: NonNullable<Extract<StationContent, { tab: "orders" }>["order"]>; active: boolean; allow: boolean; busy: boolean;
  save: (command: StationCommand) => void; back: () => void; openPackage: (id: string) => void;
}) {
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const available = order.lines.some((line) => unclaimed(line) > 0);
  function pick(code: string) {
    const matches = order.lines.filter(({ product }) => product.sku === code || product.barcode === code);
    if (matches.length !== 1) {
      setError(matches.length ? "This code matches several items. Enter the quantity manually." : "This code is outside the selected order.");
      return;
    }
    const line = matches[0];
    if (Number(counts[line.id] ?? 0) >= unclaimed(line)) {
      setError("The scan exceeds the available pick quantity.");
      return;
    }
    setCounts((current) => ({ ...current, [line.id]: String(Math.min(unclaimed(line), Number(current[line.id] ?? 0) + 1)) }));
    setError("");
    setFeedback("Added one " + line.product.name + ".");
  }
  function submit() {
    const lines = order.lines.flatMap((line) => {
      const quantity = Number(counts[line.id] ?? 0);
      return quantity ? [{ lineId: line.id, quantity }] : [];
    });
    if (!lines.length || lines.length > 30 || order.lines.some((line) => {
      const quantity = Number(counts[line.id] ?? 0);
      return !Number.isInteger(quantity) || quantity < 0 || quantity > unclaimed(line);
    })) {
      setError("Enter up to 30 whole pick quantities within the available allocation.");
      return;
    }
    setError("");
    save({ change: "pick", orderId: order.id, lines });
  }
  return <>
    <Panel title={"Order #" + order.number}>
      <Action label="Back to orders" onPress={back} />
      {order.promisedOn && <Text style={styles.muted}>Promised {order.promisedOn}</Text>}
      {allow && available && <ScanField title="Scan item barcode or exact SKU" onCode={pick} active={active} disabled={busy} />}
      <Feedback text={error} error />
      <Feedback text={feedback} />
      {!available && <Feedback text="No allocated units are available to pick." />}
    </Panel>
    {order.lines.map((line) => <Panel key={line.id} title={line.product.name}>
      <Text style={styles.muted}>{line.product.sku}</Text>
      <Text style={styles.body}>Ordered {line.ordered} · Fulfilled {line.fulfilled} · Cancelled {line.cancelled}</Text>
      <Text style={styles.muted}>Available to pick {unclaimed(line)} · Packed {line.claimed}</Text>
      {allow && unclaimed(line) > 0 && <Field label={"Pick " + line.product.name} keyboardType="number-pad"
        value={counts[line.id] ?? ""} onChangeText={(value) => setCounts((current) => ({ ...current, [line.id]: value }))}
        editable={!busy} maxLength={7} />}
    </Panel>)}
    {allow && available && <Action label="Save picked items as draft" onPress={submit} primary disabled={busy} />}
    {order.packages.map((parcel) => <Action key={parcel.id} label={"Package #" + parcel.number + " · " + labels[parcel.status]}
      onPress={() => openPackage(parcel.id)} />)}
  </>;
}

export function ShipmentList({ content, filter, open }: {
  content: Extract<StationContent, { tab: "shipments" }> | null; filter: (tracking: string) => void; open: (id: string) => void;
}) {
  const [tracking, setTracking] = useState("");
  return <>
    <Panel title="Packages and shipments">
      <Field label="Tracking number" value={tracking} onChangeText={setTracking} maxLength={120} autoCapitalize="none"
        onSubmitEditing={() => filter(tracking.trim())} returnKeyType="search" />
      <Action label="Find shipment" onPress={() => filter(tracking.trim())} />
    </Panel>
    {content?.rows.map((row) => <Panel key={row.id} title={"Package #" + row.number + " · " + labels[row.status]}>
      <Text style={styles.muted}>Order #{row.orderNumber}{row.tracking && " · " + row.tracking}</Text>
      <Action label={"Open package #" + row.number} onPress={() => open(row.id)} />
    </Panel>)}
    {content && !content.rows.length && <Feedback text="No packages match this warehouse search." />}
  </>;
}

export function PackageDetail({ parcel, allow, busy, save, back, openOrder }: {
  parcel: StationPackage; allow: boolean; busy: boolean; save: (command: StationCommand) => void;
  back: () => void; openOrder: (id: string) => void;
}) {
  const [date, setDate] = useState(today);
  const [carrier, setCarrier] = useState(parcel.shipment?.carrier ?? "");
  const [tracking, setTracking] = useState(parcel.shipment?.tracking ?? "");
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const remaining = parcel.items.filter((line) => line.delivered < line.quantity);

  function submit() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { setError("Enter a date in YYYY-MM-DD format."); return; }
    if (parcel.status === "PACKED") {
      if (!carrier.trim() || !tracking.trim()) { setError("Enter a carrier and tracking number."); return; }
      setError("");
      save({ change: "ship", packageId: parcel.id, shippedOn: date, carrier: carrier.trim(), tracking: tracking.trim() });
      return;
    }
    const lines = remaining.flatMap((item) => {
      const quantity = Number(counts[item.lineId] ?? 0);
      return quantity ? [{ lineId: item.lineId, quantity }] : [];
    });
    if (!lines.length || remaining.some((item) => {
      const quantity = Number(counts[item.lineId] ?? 0);
      return !Number.isInteger(quantity) || quantity < 0 || quantity > item.quantity - item.delivered;
    })) { setError("Enter whole delivery quantities within the pending quantities."); return; }
    setError("");
    save({ change: "deliver", packageId: parcel.id, deliveredOn: date, lines });
  }

  return <>
    <Panel title={"Package #" + parcel.number + " · " + labels[parcel.status]}>
      <View style={styles.row}><Action label="Back to shipments" onPress={back} />
        <Action label={"Order #" + parcel.order.number} onPress={() => openOrder(parcel.order.id)} /></View>
      {parcel.shipment && <>
        <Text style={styles.body}>{parcel.shipment.carrier} · {parcel.shipment.tracking}</Text>
        <Text style={styles.muted}>Shipped {parcel.shipment.shippedOn}</Text>
        {parcel.shipment.lastDeliveryOn && <Text style={styles.muted}>Latest delivery {parcel.shipment.lastDeliveryOn}</Text>}
      </>}
      {parcel.items.map((item) => <Text key={item.lineId} style={styles.body}>
        {item.product.name} · {item.quantity} units{parcel.shipment && " · " + item.delivered + " delivered"}
      </Text>)}
      {allow && parcel.status === "DRAFT" && <Action label="Mark packed" primary disabled={busy}
        onPress={() => save({ change: "pack", packageId: parcel.id })} />}
    </Panel>
    {allow && (parcel.status === "PACKED" || (parcel.status === "SHIPPED" && remaining.length > 0)) &&
      <Panel title={parcel.status === "PACKED" ? "Dispatch package" : "Update delivery"}>
        <Field label={(parcel.status === "PACKED" ? "Shipping" : "Delivery") + " date (YYYY-MM-DD)"} value={date} onChangeText={setDate}
          editable={!busy} maxLength={10} />
        {parcel.status === "PACKED" ? <>
          <Field label="Carrier" value={carrier} onChangeText={setCarrier} maxLength={80} editable={!busy} />
          <Field label="Tracking number" value={tracking} onChangeText={setTracking} maxLength={120} editable={!busy} />
        </> : remaining.map((item) => <Fragment key={item.lineId}>
          <Field label={"Delivered " + item.product.name + " · up to " + (item.quantity - item.delivered)}
            keyboardType="number-pad" maxLength={7} value={counts[item.lineId] ?? ""}
            onChangeText={(value) => setCounts((current) => ({ ...current, [item.lineId]: value }))} editable={!busy} />
        </Fragment>)}
        <Feedback text={error} error />
        <Action label={parcel.status === "PACKED" ? "Mark shipped" : "Record delivery"} onPress={submit} primary disabled={busy} />
      </Panel>}
    {allow && parcel.shipment && <ShipmentIssue key={parcel.id + parcel.shipment.tracking} parcel={parcel} busy={busy} save={save} />}
  </>;
}

function ShipmentIssue({ parcel, busy, save }: { parcel: StationPackage; busy: boolean; save: (command: StationCommand) => void }) {
  const [open, setOpen] = useState(false);
  const [correct, setCorrect] = useState(false);
  const [reason, setReason] = useState("");
  const [tracking, setTracking] = useState(parcel.shipment?.tracking ?? "");
  const [carrier, setCarrier] = useState(parcel.shipment?.carrier ?? "");
  return <Panel title="Shipment issue or tracking correction">
    <Action label={open ? "Close issue form" : "Open issue form"} onPress={() => setOpen(!open)} />
    {open && <>
      <Field label="Issue description" value={reason} onChangeText={setReason} maxLength={300} editable={!busy} />
      <Action label={correct ? "Keep current tracking" : "Correct carrier and tracking"} onPress={() => setCorrect(!correct)} disabled={busy} />
      {correct && <>
        <Field label="Corrected carrier" value={carrier} onChangeText={setCarrier} maxLength={80} editable={!busy} />
        <Field label="Corrected tracking number" value={tracking} onChangeText={setTracking} maxLength={120} editable={!busy} />
      </>}
      <Action label="Record issue" disabled={busy || reason.trim().length < 3 || (correct && (!carrier.trim() || !tracking.trim()))}
        onPress={() => save({ change: "issue", packageId: parcel.id, reason: reason.trim(),
          ...(correct ? { correction: { carrier: carrier.trim(), tracking: tracking.trim() } } : {}) })} />
    </>}
  </Panel>;
}

