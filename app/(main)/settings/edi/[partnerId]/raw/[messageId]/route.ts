import { z } from "zod";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { privateDocumentError } from "@/lib/private-document-response";
import { availableRaw } from "@/lib/edi/exchange";
import { assertEdiLinksScope, ediAdministrator, EdiError, requirePartnerScope } from "@/lib/edi/sources";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const ids = z.object({ partnerId: z.string().uuid(), messageId: z.string().uuid() });

export async function GET(_request: Request, { params }: { params: Promise<z.infer<typeof ids>> }) {
  const route = ids.safeParse(await params);
  const session = await warehouseIdentity();
  if (!route.success || !session.businessId || !session.userId) return privateDocumentError("Document unavailable");
  try {
    const actor = await ediAdministrator(prisma, session.userId, session.businessId);
    const { messageId, partnerId } = route.data;
    const message = await prisma.ediMessage.findFirst({
      where: { id: messageId, businessId: actor.businessId, partnerId }, include: { partner: true },
    });
    if (!message) return privateDocumentError("Document unavailable");
    await requirePartnerScope(prisma, actor, message.partner, false);
    await assertEdiLinksScope(prisma, message.partner, message);
    return new Response(availableRaw(message), { headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="seed-edi-${message.id}.txt"`,
      "Cache-Control": "private, no-store, max-age=0",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow",
    } });
  } catch (error) {
    return error instanceof EdiError && error.code === "RAW_EXPIRED"
      ? privateDocumentError(error.message, 410)
      : privateDocumentError("Document unavailable");
  }
}
