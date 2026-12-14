import { z } from "zod";
import { renderDocument, templateSnapshot } from "@/lib/document-layout";

export const packingSlipSnapshot = z.object({
  format: z.literal(1),
  packageNumber: z.number().int(),
  orderNumber: z.number().int(),
  business: z.string(),
  warehouse: z.string(),
  warehouseCode: z.string(),
  recipient: z.string().nullable(),
  items: z.array(z.object({ name: z.string(), sku: z.string(), quantity: z.number().int().positive(), description: z.string().nullable().optional() })).min(1),
  template: templateSnapshot.optional(),
});

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string) => text.replace(/[&<>"']/g, (character) => entities[character]);

export function renderPackingSlip(
  snapshot: z.infer<typeof packingSlipSnapshot>,
  slip: { revision: number; issuedAt: Date },
  options: { nonce?: string; historical: boolean; showRecipient: boolean; download?: string; preview?: boolean },
) {
  const issuedDate = slip.issuedAt.toISOString().slice(0, 10);
  const notice = options.preview ? "Preview · Pack this package to issue its slip."
    : options.historical ? "Historical slip. Open the package to check its current status." : undefined;
  if (snapshot.template) return renderDocument({
    format: 1, kind: "PACKING_SLIP", source: `Order #${snapshot.orderNumber} · Package #${snapshot.packageNumber}${options.preview ? "" : ` · Issue ${slip.revision}`}`,
    date: issuedDate, business: snapshot.business, warehouse: `${snapshot.warehouse} (${snapshot.warehouseCode})`,
    party: snapshot.recipient ?? undefined, references: [], currency: "", totals: [],
    lines: snapshot.items.map((item) => ({ item: item.name, sku: item.sku, quantity: item.quantity.toString(), description: item.description ?? undefined })),
  }, snapshot.template, { ...options, notice, hideParty: !options.showRecipient, issuedOn: options.preview ? undefined : issuedDate });
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Packing slip · Package #${snapshot.packageNumber}</title>
  <style>
    body { font: 1rem/1.5 system-ui, sans-serif; color: #171717; max-width: 42rem; margin: 2rem auto; padding: 0 1rem; }
    h1 { margin-bottom: .25rem; }
    p { margin: .45rem 0; }
    table { border-collapse: collapse; width: 100%; margin-top: 1.25rem; }
    th, td { border-bottom: 1px solid #bbb; text-align: left; padding: .45rem; overflow-wrap: anywhere; }
    th:last-child, td:last-child { text-align: right; }
    tr { break-inside: avoid; }
    button { margin-bottom: .5rem; padding: .4rem .8rem; }
    .historical { border: 1px solid #777; padding: .4rem .6rem; font-weight: bold; }
    @media print { .screen-only { display: none; } body { max-width: none; margin: 0; padding: 0; } }
  </style>
</head>
<body>
  ${options.nonce ? `<div class="screen-only"><button type="button" id="print">Print</button> ${options.download ? '<a href="?download=pdf">Download PDF</a>' : ""}</div>` : ""}
  ${options.historical ? '<p class="historical">Historical slip. Open the package to check its current status.</p>' : ""}
  <h1>Packing slip</h1>
  <p>${escape(snapshot.business)} · ${escape(snapshot.warehouse)} (${escape(snapshot.warehouseCode)})</p>
  <p>Order #${snapshot.orderNumber} · Package #${snapshot.packageNumber} · Issue ${slip.revision}</p>
  <p>Issued <time datetime="${slip.issuedAt.toISOString()}">${slip.issuedAt.toISOString().slice(0, 10)}</time></p>
  ${options.showRecipient && snapshot.recipient ? `<p>Recipient ${escape(snapshot.recipient)}</p>` : ""}
  <table>
    <thead><tr><th scope="col">Item</th><th scope="col">SKU</th><th scope="col">Quantity</th></tr></thead>
    <tbody>${snapshot.items.map((item) => `<tr><td>${escape(item.name)}</td><td>${escape(item.sku)}</td><td>${item.quantity}</td></tr>`).join("")}</tbody>
  </table>
  ${options.nonce ? `<script nonce="${options.nonce}">document.getElementById("print").addEventListener("click", () => window.print());</script>` : ""}
</body>
</html>`;
}
