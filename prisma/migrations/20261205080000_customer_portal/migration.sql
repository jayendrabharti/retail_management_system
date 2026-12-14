-- CreateEnum
CREATE TYPE "PortalPaymentStatus" AS ENUM ('STARTING', 'OPEN', 'PENDING', 'PAID', 'CANCELLED', 'FAILED', 'REVIEW', 'REFUNDED');

-- AlterTable
ALTER TABLE "issued_documents" ADD COLUMN     "portalPartyId" TEXT,
ADD COLUMN     "portalPublishedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "customer_portal_members" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "authUserId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "displayName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "customer_portal_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_portal_invites" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "acceptedBy" TEXT,

    CONSTRAINT "customer_portal_invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_payments" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "live" BOOLEAN NOT NULL,
    "status" "PortalPaymentStatus" NOT NULL DEFAULT 'STARTING',
    "sessionId" TEXT,
    "intentId" TEXT,
    "appliedAt" TIMESTAMP(3),
    "reviewReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "portal_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_payment_events" (
    "providerId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_payment_events_pkey" PRIMARY KEY ("providerId")
);

-- CreateTable
CREATE TABLE "portal_payment_refunds" (
    "providerId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_payment_refunds_pkey" PRIMARY KEY ("providerId")
);

-- CreateIndex
CREATE INDEX "customer_portal_members_businessId_partyId_idx" ON "customer_portal_members"("businessId", "partyId");

-- CreateIndex
CREATE INDEX "customer_portal_members_authUserId_revokedAt_idx" ON "customer_portal_members"("authUserId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "customer_portal_members_businessId_authUserId_key" ON "customer_portal_members"("businessId", "authUserId");

-- CreateIndex
CREATE UNIQUE INDEX "customer_portal_invites_tokenHash_key" ON "customer_portal_invites"("tokenHash");

-- CreateIndex
CREATE INDEX "customer_portal_invites_businessId_partyId_createdAt_idx" ON "customer_portal_invites"("businessId", "partyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "portal_payments_sessionId_key" ON "portal_payments"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "portal_payments_intentId_key" ON "portal_payments"("intentId");

-- CreateIndex
CREATE INDEX "portal_payments_businessId_partyId_createdAt_idx" ON "portal_payments"("businessId", "partyId", "createdAt");

-- CreateIndex
CREATE INDEX "portal_payments_businessId_saleId_status_idx" ON "portal_payments"("businessId", "saleId", "status");

-- CreateIndex
CREATE INDEX "portal_payment_events_paymentId_receivedAt_idx" ON "portal_payment_events"("paymentId", "receivedAt");

-- CreateIndex
CREATE INDEX "portal_payment_refunds_paymentId_idx" ON "portal_payment_refunds"("paymentId");

-- CreateIndex
CREATE INDEX "issued_documents_businessId_portalPartyId_portalPublishedAt_idx" ON "issued_documents"("businessId", "portalPartyId", "portalPublishedAt");

-- AddForeignKey
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_portalPartyId_businessId_fkey" FOREIGN KEY ("portalPartyId", "businessId") REFERENCES "parties"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_portal_members" ADD CONSTRAINT "customer_portal_members_partyId_businessId_fkey" FOREIGN KEY ("partyId", "businessId") REFERENCES "parties"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_portal_invites" ADD CONSTRAINT "customer_portal_invites_partyId_businessId_fkey" FOREIGN KEY ("partyId", "businessId") REFERENCES "parties"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_payments" ADD CONSTRAINT "portal_payments_partyId_businessId_fkey" FOREIGN KEY ("partyId", "businessId") REFERENCES "parties"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_payments" ADD CONSTRAINT "portal_payments_saleId_businessId_fkey" FOREIGN KEY ("saleId", "businessId") REFERENCES "sales"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_payments" ADD CONSTRAINT "portal_payments_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "issued_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_payment_events" ADD CONSTRAINT "portal_payment_events_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "portal_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_payment_refunds" ADD CONSTRAINT "portal_payment_refunds_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "portal_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "customer_portal_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "customer_portal_invites" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "portal_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "portal_payment_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "portal_payment_refunds" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "issued_documents" ADD CONSTRAINT portal_document_scope CHECK (
  ("portalPartyId" IS NULL AND "portalPublishedAt" IS NULL)
  OR ("portalPartyId" IS NOT NULL AND "kind" = 'INVOICE' AND "sourceType" = 'SALE')
);
ALTER TABLE "customer_portal_invites" ADD CONSTRAINT portal_invite_validity CHECK (
  "tokenHash" ~ '^[0-9a-f]{64}$' AND "expiresAt" > "createdAt"
  AND (("acceptedAt" IS NULL) = ("acceptedBy" IS NULL))
);
ALTER TABLE "portal_payments" ADD CONSTRAINT portal_payment_validity CHECK (
  "amountMinor" BETWEEN 1 AND 99999999 AND "currency" ~ '^[A-Z]{3}$' AND "expiresAt" > "createdAt"
);
ALTER TABLE "portal_payment_refunds" ADD CONSTRAINT portal_refund_positive CHECK ("amountMinor" > 0);
CREATE UNIQUE INDEX portal_payment_one_active_checkout
  ON "portal_payments" ("businessId", "saleId") WHERE "status" IN ('STARTING', 'OPEN', 'PENDING');
