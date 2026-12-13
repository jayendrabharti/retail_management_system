import { currentWarehouseActor } from "@/lib/current-warehouse-access";
import { documentNumber, issuedSnapshot, renderDocument } from "@/lib/document-layout";
import { privateDocumentError, privateDocumentResponse } from "@/lib/private-document-response";
import { warehouseScope } from "@/lib/warehouse-access";
import prisma from "@/prisma/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const missing = () => privateDocumentError("Document not found or access denied");

export async function GET(request: Request, context: { params: Promise<{ documentId: string }> }) {
  const { documentId } = await context.params;
  if (!documentId || documentId.length > 160) return missing();
  const actor = await currentWarehouseActor().catch(() => null);
  if (!actor?.isAdmin) return missing();
  const row = await prisma.issuedDocument.findFirst({ where: { id: documentId, businessId: actor.businessId, warehouse: warehouseScope(actor) },
    include: { replacements: { select: { number: true }, take: 1 } } });
  if (!row) return missing();
  const snapshot = issuedSnapshot.parse(row.snapshot);
  const number = documentNumber(row.kind, row.number);
  const replacement = row.replacements[0];
  return privateDocumentResponse(request, number, (nonce) => renderDocument(snapshot.document, snapshot.template, {
    number, nonce, download: "?download=pdf", correction: snapshot.correction, issuedOn: row.issuedAt.toISOString().slice(0, 10),
    ...(replacement ? { notice: `Superseded by ${documentNumber(row.kind, replacement.number)}` } : {}),
  }));
}
