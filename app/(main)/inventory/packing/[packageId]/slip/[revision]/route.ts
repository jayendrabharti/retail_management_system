import { currentWarehouseActor } from "@/lib/current-warehouse-access";
import { buildPackingSlipSnapshot, packingSlipItem } from "@/lib/packing-document-data";
import { packingSlipSnapshot, renderPackingSlip } from "@/lib/packing-slip";
import { privateDocumentError, privateDocumentResponse } from "@/lib/private-document-response";
import { warehouseScope } from "@/lib/warehouse-access";
import prisma from "@/prisma/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const notFound = () => privateDocumentError("Packing slip not found or access denied");

export async function GET(request: Request, context: { params: Promise<{ packageId: string; revision: string }> }) {
  const { packageId, revision } = await context.params;
  if (!packageId || packageId.length > 160 || !(revision === "preview" || /^[1-9]\d{0,8}$/.test(revision))) return notFound();
  const actor = await currentWarehouseActor().catch(() => null);
  if (!actor) return notFound();
  const scope = { businessId: actor.businessId, order: { warehouse: warehouseScope(actor, "canPack") } };
  if (revision === "preview") {
    if (new URL(request.url).searchParams.has("download")) return notFound();
    const parcel = await prisma.warehousePackage.findFirst({ where: { ...scope, id: packageId, status: "DRAFT" },
      include: { items: packingSlipItem } });
    if (!parcel?.items.length) return notFound();
    const snapshot = packingSlipSnapshot.parse(await buildPackingSlipSnapshot(prisma, parcel));
    return privateDocumentResponse(request, "preview", () => renderPackingSlip(snapshot, { revision: 0, issuedAt: new Date() },
      { preview: true, historical: false, showRecipient: actor.isAdmin }));
  }
  const slip = await prisma.warehousePackingSlip.findFirst({
    where: { packageId, revision: Number(revision), package: scope },
    include: { package: { select: { status: true, slipRevision: true } } },
  });
  if (!slip) return notFound();
  const snapshot = packingSlipSnapshot.parse(slip.snapshot);
  const historical = slip.revision !== slip.package.slipRevision || ["DRAFT", "CANCELLED"].includes(slip.package.status);
  return privateDocumentResponse(request, `packing-slip-${snapshot.packageNumber}-${slip.revision}`, (nonce) =>
    renderPackingSlip(snapshot, slip, { nonce, historical, showRecipient: actor.isAdmin, download: "?download=pdf" }));
}
