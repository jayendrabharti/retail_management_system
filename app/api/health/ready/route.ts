import prisma from "@/prisma/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL statement_timeout = '750ms'`;
      await tx.business.findFirst({ select: { id: true } });
      await tx.warehouse.findFirst({ select: { id: true } });
      await tx.integrationJob.findFirst({ select: { id: true } });
      await tx.portalPayment.findFirst({ select: { id: true } });
    }, { maxWait: 750, timeout: 1500 });
    return Response.json({ status: "ready" }, { headers });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503, headers });
  }
}
