import type { ReactNode } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { getReportingTagContextAction } from "@/actions/reporting-tags";

export type TagContext = NonNullable<Awaited<ReturnType<typeof getReportingTagContextAction>>["data"]>;
export const selectClass = "border-input bg-background h-9 rounded-md border px-3 text-sm";
export const fieldText = (form: FormData, field: string) => String(form.get(field) ?? "").trim();

export function Field({ title, children }: { title: string; children: ReactNode }) {
  return <label className="grid gap-1 text-sm font-medium"><span>{title}</span>{children}</label>;
}

export function TagPanel({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="grid gap-3">{children}</CardContent></Card>;
}

export function WarehouseOptions({ warehouses }: { warehouses: TagContext["warehouses"] }) {
  return <><option value="">All accessible warehouses</option>{warehouses.map((warehouse) =>
    <option key={warehouse.id} value={warehouse.id}>{warehouse.name} ({warehouse.code})</option>)}</>;
}
