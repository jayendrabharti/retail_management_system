import prisma from "@/prisma/client";
import { createStripe, stripeConfig } from "@/lib/customer-portal/stripe";
import { receiveStripeWebhook } from "@/lib/customer-portal/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const config = stripeConfig();
  if (!config) return new Response(null, { status: 503 });
  return receiveStripeWebhook(prisma, createStripe(config), config, request);
}

