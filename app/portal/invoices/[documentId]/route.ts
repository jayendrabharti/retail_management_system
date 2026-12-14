import prisma from "@/prisma/client";
import { requirePortalAccount } from "@/lib/customer-portal/access";
import { customerInvoiceCopy, portalInvoice } from "@/lib/customer-portal/documents";
import { portalIdentity } from "@/lib/customer-portal/identity";
import { renderDocument } from "@/lib/document-layout";
import { privateDocumentError, privateDocumentResponse } from "@/lib/private-document-response";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ documentId: string }> }) {
  const identity = await portalIdentity();
  const shop = new URL(request.url).searchParams.get("shop");
  const { documentId } = await context.params;
  if (!identity || !shop) return privateDocumentError("Invoice not found or access denied.");
  const invoice = await prisma.$transaction(async (tx) => {
    const account = await requirePortalAccount(tx, identity, shop);
    return portalInvoice(tx, account, documentId);
  }, { isolationLevel: "RepeatableRead" }).catch(() => null);
  if (!invoice) return privateDocumentError("Invoice not found or access denied.");
  const copy = customerInvoiceCopy(invoice);
  return privateDocumentResponse(request, copy.number, (nonce) => renderDocument(copy.document, copy.template, {
    nonce, number: copy.number, issuedOn: invoice.row.issuedAt.toISOString().slice(0, 10),
    download: "?" + new URLSearchParams({ shop, download: "pdf" }),
  }));
}

