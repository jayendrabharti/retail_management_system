import { z } from "zod";

export const documentKind = z.enum(["SALES_ORDER", "PURCHASE_ORDER", "INVOICE", "PACKING_SLIP", "QUOTATION", "SALES_RETURN"]);
export type DocumentKind = z.infer<typeof documentKind>;
export const documentLabels: Record<DocumentKind, string> = {
  SALES_ORDER: "Sales order", PURCHASE_ORDER: "Purchase order", INVOICE: "Invoice",
  PACKING_SLIP: "Packing slip", QUOTATION: "Quotation", SALES_RETURN: "Sales return",
};
const numberPrefixes = {
  SALES_ORDER: "SO", PURCHASE_ORDER: "PO", INVOICE: "INV", PACKING_SLIP: "PK",
  QUOTATION: "QT", SALES_RETURN: "RET",
};
export const documentNumber = (kind: DocumentKind, number: number) => `DOC-${numberPrefixes[kind]}-${String(number).padStart(6, "0")}`;

export function documentSourceUrl(kind: DocumentKind, warehouse: string, sourceType: string, source: string) {
  return `/bills/documents?${new URLSearchParams({ kind, warehouse, sourceType, source })}`;
}

export const columns = {
  item: "Item", sku: "SKU", description: "Description", quantity: "Quantity",
  unitPrice: "Unit price", discount: "Discount %", tax: "Tax %",
};
const column = z.enum(["item", "sku", "description", "quantity", "unitPrice", "discount", "tax"]);
export type Column = z.infer<typeof column>;
const plain = (max: number) => z.string().trim().max(max);
export const templateSettings = z.object({
  layout: z.enum(["classic", "modern", "compact"]),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Enter a six-digit hex color such as #244668"),
  font: z.enum(["sans", "serif", "mono"]),
  brandName: plain(120), tagline: plain(160), contact: plain(400), notes: plain(1000), terms: plain(1600),
  showParty: z.boolean(), showWarehouse: z.boolean(), showSourceNotes: z.boolean(),
  columns: z.array(column).min(2).max(7).refine((values) => new Set(values).size === values.length &&
    values.includes("item") && values.includes("quantity"), "Each column can appear once. Item and quantity are required."),
});
export type TemplateSettings = z.infer<typeof templateSettings>;
export const physicalColumns: Column[] = ["item", "sku", "description", "quantity"];
export const gallery = [
  { name: "Classic", layout: "classic", accent: "#244668", font: "sans" },
  { name: "Modern", layout: "modern", accent: "#215C4D", font: "serif" },
  { name: "Compact", layout: "compact", accent: "#403B54", font: "mono" },
] as const;

export function gallerySettings(kind: DocumentKind, layout: TemplateSettings["layout"] = "classic"): TemplateSettings {
  const preset = gallery.find((item) => item.layout === layout) ?? gallery[0];
  return {
    layout: preset.layout, accent: preset.accent, font: preset.font,
    brandName: "", tagline: "", contact: "", notes: "", terms: "", showParty: true, showWarehouse: true, showSourceNotes: true,
    columns: kind === "PACKING_SLIP" ? [...physicalColumns] : [...physicalColumns, "unitPrice", "discount", "tax"],
  };
}

export const templateSnapshot = z.object({
  id: z.string().nullable(), name: z.string(), version: z.number().int().positive(), settings: templateSettings,
});
export type TemplateSnapshot = z.infer<typeof templateSnapshot>;
export const documentSnapshot = z.object({
  format: z.literal(1), kind: documentKind, source: z.string(), date: z.string(),
  business: z.string(), warehouse: z.string(), party: z.string().optional(), shipping: z.string().optional(),
  references: z.array(z.string()), notes: z.string().optional(), terms: z.string().optional(),
  currency: z.string(), lines: z.array(z.object({
    item: z.string(), sku: z.string(), description: z.string().optional(), quantity: z.string(),
    unitPrice: z.string().optional(), discount: z.string().optional(), tax: z.string().optional(),
  })),
  totals: z.array(z.object({ label: z.string(), amount: z.string() })),
});
export type DocumentSnapshot = z.infer<typeof documentSnapshot>;
export const issuedSnapshot = z.object({ document: documentSnapshot, template: templateSnapshot, correction: z.string().optional() });

export function sampleDocument(kind: DocumentKind): DocumentSnapshot {
  const packing = kind === "PACKING_SLIP";
  return {
    format: 1, kind, source: packing ? "Order #42 · Package #7" : "Source #42", date: "2026-12-04",
    business: "SEED Trading", warehouse: "Main Warehouse", party: "Sample Trading Co.\n12 Market Street",
    references: [], currency: "INR",
    lines: [{ item: "Reusable storage box", sku: "BOX-100", description: "30 litre box with a snap-fit lid", quantity: "4",
      ...(packing ? {} : { unitPrice: "250.00", tax: "5", discount: "10" }) }],
    totals: packing ? [] : [{ label: "Subtotal", amount: "1000.00" }, { label: "Discount", amount: "100.00" },
      { label: "Tax", amount: "45.00" }, { label: "Total", amount: "945.00" }],
  };
}

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string) => text.replace(/[&<>"']/g, (character) => entities[character]);
const fonts = { sans: "Arial, sans-serif", serif: "Georgia, serif", mono: "Consolas, monospace" };
const widths: Record<Column, number> = { item: 24, sku: 12, description: 31, quantity: 12, unitPrice: 10, discount: 12, tax: 9 };

function luminance(color: string) {
  const rgb = [1, 3, 5].map((start) => {
    const value = Number.parseInt(color.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

export function renderDocument(
  snapshot: DocumentSnapshot,
  template: TemplateSnapshot,
  options: { number?: string; issuedOn?: string; correction?: string; notice?: string; nonce?: string; download?: string; hideParty?: boolean } = {},
) {
  const style = template.settings;
  const title = documentLabels[snapshot.kind];
  const visibleColumns = style.columns.filter((key) => physicalColumns.includes(key) || snapshot.lines.some((line) => line[key] !== undefined));
  const totalWidth = visibleColumns.reduce((sum, key) => sum + widths[key], 0);
  const accentBrightness = luminance(style.accent);
  const heading = style.brandName || snapshot.business;
  const notes = [style.showSourceNotes ? snapshot.notes : undefined, style.notes].filter(Boolean).join("\n\n");
  const terms = [snapshot.terms, style.terms].filter(Boolean).join("\n\n");
  const textBlock = (label: string, value: string) => `<section class="text-block"><h2>${escape(label)}</h2><p>${escape(value)}</p></section>`;
  const partyLabel = snapshot.kind === "PACKING_SLIP" ? "Recipient" : snapshot.kind === "PURCHASE_ORDER" ? "Supplier" : "Customer";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}${options.number ? " · " + escape(options.number) : ""}</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body { margin: 1.5rem auto; padding: 0 1rem; max-width: 52rem; color: #171717; font: 10pt/1.4 ${fonts[style.font]}; }
  header { border-bottom: 2px solid ${style.accent}; padding-bottom: 10px; break-inside: avoid; }
  .modern header { border-top: 8px solid ${style.accent}; padding-top: 12px; }
  .compact th, .compact td { padding: 4px 5px; }
  h1, h2, p { margin: 0; }
  h1 { font-size: 22pt; color: ${accentBrightness > 0.3 ? "#171717" : style.accent}; }
  h2 { font-size: 12pt; }
  p { margin-top: 3px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .notice { border: 1px solid #777; padding: 6px; margin: 0 0 10px; font-weight: bold; }
  table { border-collapse: collapse; table-layout: fixed; width: 100%; margin-top: 14px; }
  thead { display: table-header-group; }
  th, td { border-bottom: 1px solid #b5b5b5; padding: 7px 5px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
  th { font-size: 9pt; color: ${accentBrightness > 0.179 ? "#000" : "#fff"}; background: ${style.accent}; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  tbody tr { break-inside: avoid; }
  .numeric { text-align: right; font-variant-numeric: tabular-nums; }
  .totals { width: min(100%, 270px); margin: 12px 0 0 auto; break-inside: avoid; }
  .totals div { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; }
  .totals div:last-child { border-top: 1px solid #666; font-weight: bold; }
  .text-block { margin-top: 14px; }
  .text-block h2 { break-after: avoid; }
  .actions { margin-bottom: 12px; display: flex; align-items: center; gap: 12px; }
  @media print { .screen-only { display: none; } body { max-width: none; margin: 0; padding: 0; } }
</style></head><body class="${style.layout}">
${options.nonce ? `<div class="actions screen-only"><button id="print" type="button">Print</button>${options.download ? `<a href="${escape(options.download)}">Download PDF</a>` : ""}</div>` : ""}
${options.notice ? `<p class="notice${snapshot.kind === "PACKING_SLIP" ? " historical" : ""}">${escape(options.notice)}</p>` : ""}
<header><h1>${title}${options.number ? " · " + escape(options.number) : ""}</h1>
<h2>${escape(heading)}</h2>
${heading !== snapshot.business ? `<p>${escape(snapshot.business)}</p>` : ""}
${style.tagline ? `<p>${escape(style.tagline)}</p>` : ""}${style.contact ? `<p>${escape(style.contact)}</p>` : ""}
<p>${escape(snapshot.source)} · ${escape(snapshot.date)}</p>
${options.issuedOn ? `<p>Issued ${escape(options.issuedOn)}</p>` : ""}
${style.showWarehouse ? `<p>${escape(snapshot.warehouse)}</p>` : ""}
${snapshot.party && style.showParty && !options.hideParty ? `<p>${partyLabel} ${escape(snapshot.party)}</p>` : ""}
${snapshot.shipping && style.showParty && !options.hideParty ? `<p>Ship to ${escape(snapshot.shipping)}</p>` : ""}
${snapshot.totals.length ? `<p>Currency ${escape(snapshot.currency)}</p>` : ""}
${snapshot.references.map((value) => `<p>${escape(value)}</p>`).join("")}
${options.correction ? `<p>${escape(options.correction)}</p>` : ""}</header>
<table aria-label="Items"><colgroup>${visibleColumns.map((key) => `<col style="width:${(widths[key] * 100 / totalWidth).toFixed(2)}%">`).join("")}</colgroup>
<thead><tr>${visibleColumns.map((key) => `<th scope="col">${columns[key]}</th>`).join("")}</tr></thead>
<tbody>${snapshot.lines.map((line) => `<tr>${visibleColumns.map((key) => key === "quantity" ? `<td>${escape(line.quantity)}</td>` :
    `<td${key === "unitPrice" || key === "tax" || key === "discount" ? ' class="numeric"' : ""}>${escape(line[key] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table>
${snapshot.totals.length ? `<div class="totals" aria-label="Totals">${snapshot.totals.map(({ label, amount }) =>
    `<div><span>${escape(label)}</span><span>${escape(snapshot.currency)} ${escape(amount)}</span></div>`).join("")}</div>` : ""}
${notes ? textBlock("Notes", notes) : ""}${terms ? textBlock("Terms", terms) : ""}
${options.nonce ? `<script nonce="${options.nonce}">document.getElementById("print").addEventListener("click", () => window.print());</script>` : ""}
</body></html>`;
}
