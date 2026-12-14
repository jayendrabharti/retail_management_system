"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, Box, PackageCheck, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { StationCommand, StationContent, StationLine, StationPackage } from "@/lib/staff-warehouse/contracts";
import { BarcodeInput } from "./barcode";

export const touch = "h-11 px-3";
export const input = "h-11 w-full text-base";
const label = "grid min-w-0 gap-1 text-sm font-medium";
const states: Record<StationPackage["status"], string> = {
  DRAFT: "Draft", PACKED: "Packed", SHIPPED: "Shipped", DELIVERED: "Delivered", CANCELLED: "Cancelled",
};
const rowPanel = "grid gap-2 rounded-lg border bg-background px-3 py-3 sm:px-4";
const today = () => {
  const local = new Date();
  local.setMinutes(local.getMinutes() - local.getTimezoneOffset());
  return local.toISOString().slice(0, 10);
};

export function ViewCard({ title, children }: { title: string; children: ReactNode }) {
  return <Card className="min-w-0 gap-3 py-4">
    <CardHeader className="px-3 sm:px-5"><CardTitle>{title}</CardTitle></CardHeader>
    <CardContent className="grid min-w-0 gap-3 px-3 sm:px-5">{children}</CardContent>
  </Card>;
}

export function InventoryRows({ rows }: { rows: Extract<StationContent, {tab: "inventory"}>["rows"] }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">No stock matches this search in this warehouse.</p>;
  return <ul className="grid gap-2 sm:grid-cols-2">
    {rows.map(({ id, product, quantity, reservedQty, availableQty }) => <li key={id} className={rowPanel}>
      <div><h3 className="break-words font-medium">{product.name}</h3>
        <p className="break-all text-xs text-muted-foreground">SKU {product.sku}{product.barcode ? " · Barcode " + product.barcode : ""}</p>
      </div>
      <dl className="grid grid-cols-3 gap-1 text-sm tabular-nums">
        <div><dt className="text-xs text-muted-foreground">On hand</dt><dd>{quantity}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Reserved</dt><dd>{reservedQty}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Available</dt><dd className="font-semibold">{availableQty}</dd></div>
      </dl>
    </li>)}
  </ul>;
}

const unclaimed = (line: StationLine) => Math.max(0, line.allocated - line.claimed);

export function PickOrder({ order, allow, busy, save, back, openPackage }: {
  order: NonNullable<Extract<StationContent, {tab: "orders"}>["order"]>; allow: boolean; busy: boolean;
  save: (command: StationCommand) => void; back: () => void; openPackage: (id: string) => void;
}) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const pickable = order.lines.some((line) => unclaimed(line) > 0);
  const picked = order.lines.flatMap((line) => counts[line.id] > 0 ? [{ lineId: line.id, quantity: counts[line.id] }] : []);
  const over = order.lines.some((line) => (counts[line.id] ?? 0) > unclaimed(line));

  function scan(code: string) {
    const matches = order.lines.filter((line) => line.product.barcode === code || line.product.sku === code);
    const [line] = matches;
    if (matches.length !== 1 || !line) {
      setMessage({ text: matches.length > 1 ? "This code matches more than one item. Enter its quantity manually." :
        "This item is not on the selected order.", error: true });
      return;
    }
    const next = (counts[line.id] ?? 0) + 1;
    if (next > unclaimed(line)) {
      setMessage({ text: "The scan exceeds the available pick quantity for " + line.product.name + ".", error: true });
      return;
    }
    setCounts((previous) => ({ ...previous, [line.id]: Math.min(unclaimed(line), (previous[line.id] ?? 0) + 1) }));
    setMessage({ text: "Added one " + line.product.name + " to this pick.", error: false });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!picked.length || over) { setMessage({ text: "Enter picked quantities within the available allocation.", error: true }); return; }
    setMessage(null);
    save({ change: "pick", orderId: order.id, lines: picked });
  }

  return <ViewCard title={"Order #" + order.number}>
    <Button type="button" className={touch + " justify-self-start"} variant="ghost" onClick={back}>
      <ArrowLeft aria-hidden="true" /> Back to orders
    </Button>
    {order.promisedOn && <p className="text-sm">Promised {order.promisedOn}</p>}
    {allow && pickable && <BarcodeInput label="Scan item barcode or exact SKU" onCode={scan} disabled={busy} />}
    {message && <p role={message.error ? "alert" : "status"} className={message.error ? "text-sm text-destructive" : "text-sm"}>{message.text}</p>}
    <form onSubmit={submit} className="grid gap-3">
      {order.lines.map((line) => <div key={line.id} className={rowPanel + " sm:grid-cols-[1fr_9rem] sm:items-end"}>
        <div>
          <h3 className="break-words font-medium">{line.product.name}</h3>
          <p className="break-all text-xs text-muted-foreground">{line.product.sku}</p>
          <p className="text-sm">Ordered {line.ordered} · Fulfilled {line.fulfilled} · Cancelled {line.cancelled}</p>
          <p className="text-sm">Available to pick {unclaimed(line)} · Packed {line.claimed}</p>
        </div>
        {allow && (unclaimed(line) > 0 || !!counts[line.id]) && <label className={label}>
          Pick {line.product.name}
          <Input className={input} type="number" inputMode="numeric" min={0} max={unclaimed(line)} step={1}
            value={counts[line.id] ?? ""} disabled={busy} onChange={(event) => {
              setCounts((current) => ({ ...current, [line.id]: Number(event.target.value) }));
              setMessage(null);
            }} />
        </label>}
      </div>)}
      {!order.lines.length && <p className="text-sm">No lines on this order.</p>}
      {allow && pickable && <Button className={touch} type="submit" disabled={busy || over || !picked.length}>
        <Box aria-hidden="true" /> Save picked items as draft
      </Button>}
      {over && <p role="alert" className="text-sm text-destructive">Available quantities changed. Review this pick.</p>}
      {!pickable && <p className="text-muted-foreground text-sm">No allocated units are available to pick.</p>}
    </form>
    {order.packages.length > 0 && <section className="grid gap-2">
      <h3 className="text-sm font-medium">Recent packages</h3>
      {order.packages.map((parcel) => <Button key={parcel.id} type="button" className={touch + " justify-start"} variant="outline"
        onClick={() => openPackage(parcel.id)}>Package #{parcel.number} · {states[parcel.status]}</Button>)}
    </section>}
  </ViewCard>;
}

function DispatchForm({ parcel, busy, save }: { parcel: StationPackage; busy: boolean; save: (command: StationCommand) => void }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    save({ change: "ship", packageId: parcel.id, shippedOn: String(data.get("date") ?? ""), carrier: String(data.get("carrier") ?? ""),
      tracking: String(data.get("tracking") ?? "") });
  }
  return <form onSubmit={submit} className="grid gap-3 rounded-lg border p-3">
    <h3 className="font-medium">Dispatch package</h3>
    <label className={label}>Shipping date<Input className={input} type="date" name="date" defaultValue={today()} required disabled={busy} /></label>
    <label className={label}>Carrier<Input className={input} name="carrier" required maxLength={80} disabled={busy} /></label>
    <label className={label}>Tracking number<Input className={input} name="tracking" autoCapitalize="off" maxLength={120} required disabled={busy} /></label>
    <Button type="submit" className={touch} disabled={busy}><Truck aria-hidden="true" /> Mark shipped</Button>
  </form>;
}

function DeliveryForm({ parcel, busy, save }: { parcel: StationPackage; busy: boolean; save: (command: StationCommand) => void }) {
  const remaining = parcel.items.filter((item) => item.delivered < item.quantity);
  if (!remaining.length) return null;
  return <form className="grid gap-3 rounded-lg border p-3" onSubmit={(event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    save({ change: "deliver", packageId: parcel.id, deliveredOn: String(data.get("date") ?? ""),
      lines: remaining.map((item) => ({ lineId: item.lineId, quantity: Number(data.get(item.lineId)) })).filter((row) => row.quantity !== 0) });
  }}>
    <h3 className="font-medium">Update delivery</h3>
    <label className={label}>Delivery date<Input className={input} type="date" name="date" min={parcel.shipment?.shippedOn}
      defaultValue={today()} required disabled={busy} /></label>
    {remaining.map((row) => <label key={row.lineId} className={label}>Delivered {row.product.name} · up to {row.quantity - row.delivered}
      <Input className={input} type="number" name={row.lineId} inputMode="numeric" min={0} max={row.quantity - row.delivered}
        step={1} placeholder="0" disabled={busy} /></label>)}
    <Button type="submit" className={touch} disabled={busy}>Record delivery</Button>
  </form>;
}

function IssueForm({ parcel, busy, save }: { parcel: StationPackage; busy: boolean; save: (command: StationCommand) => void }) {
  const [correct, setCorrect] = useState(false);
  return <details className="rounded-lg border px-3">
    <summary className="flex min-h-11 cursor-pointer items-center font-medium">Shipment issue or tracking correction</summary>
    <form className="grid gap-3 pb-3" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      save({ change: "issue", packageId: parcel.id, reason: String(data.get("reason") ?? ""), correction: correct
        ? { carrier: String(data.get("carrier") ?? ""), tracking: String(data.get("tracking") ?? "") } : undefined });
    }}>
      <label className={label}>Issue description<Input className={input} name="reason" minLength={3} maxLength={300} required disabled={busy} /></label>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-5" checked={correct} onChange={(event) => setCorrect(event.target.checked)} disabled={busy} />
        Correct carrier and tracking
      </label>
      {correct && <>
        <label className={label}>Corrected carrier<Input className={input} name="carrier" defaultValue={parcel.shipment?.carrier}
          maxLength={80} required disabled={busy} /></label>
        <label className={label}>Corrected tracking number<Input className={input} name="tracking" defaultValue={parcel.shipment?.tracking}
          maxLength={120} required disabled={busy} /></label>
      </>}
      <Button type="submit" className={touch} variant="outline" disabled={busy}>Record issue</Button>
    </form>
  </details>;
}

export function PackageDetail({ parcel, allow, busy, save, back, openOrder }: {
  parcel: StationPackage; allow: boolean; busy: boolean; save: (command: StationCommand) => void;
  back: () => void; openOrder: (id: string) => void;
}) {
  return <ViewCard title={"Package #" + parcel.number}>
    <div className="flex flex-wrap gap-2">
      <Button type="button" className={touch} variant="ghost" onClick={back}><ArrowLeft aria-hidden="true" /> Back to shipments</Button>
      <Button type="button" className={touch} variant="outline" onClick={() => openOrder(parcel.order.id)}>Order #{parcel.order.number}</Button>
    </div>
    <p className="font-medium">{states[parcel.status]}</p>
    {parcel.shipment && <dl className={rowPanel + " text-sm"}>
      <div><dt className="text-muted-foreground">Carrier</dt><dd className="break-words">{parcel.shipment.carrier}</dd></div>
      <div><dt className="text-muted-foreground">Tracking number</dt><dd className="break-all">{parcel.shipment.tracking}</dd></div>
      <div><dt className="text-muted-foreground">Shipped</dt><dd>{parcel.shipment.shippedOn}</dd></div>
      {parcel.shipment.lastDeliveryOn && <div><dt className="text-muted-foreground">Most recent delivery</dt><dd>{parcel.shipment.lastDeliveryOn}</dd></div>}
    </dl>}
    <ul className="grid gap-2 text-sm">{parcel.items.map((row) => <li key={row.lineId} className={rowPanel}>
      <span className="break-words font-medium">{row.product.name}</span>
      <span>Quantity {row.quantity}{parcel.shipment && " · Delivered " + row.delivered}</span>
    </li>)}</ul>
    {allow && parcel.status === "DRAFT" && <Button className={touch} type="button" disabled={busy}
      onClick={() => save({ change: "pack", packageId: parcel.id })}><PackageCheck aria-hidden="true" /> Mark packed</Button>}
    {allow && parcel.status === "PACKED" && <DispatchForm parcel={parcel} busy={busy} save={save} />}
    {allow && parcel.status === "SHIPPED" && <DeliveryForm parcel={parcel} busy={busy} save={save} />}
    {allow && parcel.shipment && <IssueForm parcel={parcel} busy={busy} save={save} />}
  </ViewCard>;
}

export function ParcelRows({ rows, open }: { rows: Extract<StationContent, {tab: "shipments"}>["rows"]; open: (id: string) => void }) {
  return rows.length ? <ul className="grid gap-2 sm:grid-cols-2">{rows.map((row) => <li key={row.id} className={rowPanel}>
    <h3 className="font-medium">Package #{row.number} · {states[row.status]}</h3>
    <p className="break-all text-sm text-muted-foreground">Order #{row.orderNumber}{row.tracking ? " · " + row.tracking : ""}</p>
    <Button className={touch + " justify-self-start"} type="button" variant="outline" onClick={() => open(row.id)}>Open package #{row.number}</Button>
  </li>)}</ul> : <p className="text-sm text-muted-foreground">No packages match this warehouse or tracking number.</p>;
}

