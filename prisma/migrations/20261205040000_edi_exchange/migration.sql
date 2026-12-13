-- CreateEnum
CREATE TYPE "EdiDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "EdiState" AS ENUM ('DRAFT', 'QUEUED', 'APPLIED', 'DUPLICATE', 'AWAITING_ACK', 'ACKNOWLEDGED', 'REJECTED', 'ACK_TIMEOUT', 'EXCEPTION');

-- CreateTable
CREATE TABLE "edi_partners" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "vendorId" TEXT,
    "name" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "receiverId" TEXT NOT NULL,
    "locationCode" TEXT NOT NULL,
    "transport" TEXT NOT NULL DEFAULT 'LOCAL_FIXTURE',
    "ackSeconds" INTEGER NOT NULL,
    "mappingVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "edi_partners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edi_mappings" (
    "partnerId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "items" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "edi_mappings_pkey" PRIMARY KEY ("partnerId","businessId","version")
);

-- CreateTable
CREATE TABLE "edi_messages" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "direction" "EdiDirection" NOT NULL,
    "kind" TEXT NOT NULL,
    "controlId" TEXT NOT NULL,
    "documentRef" TEXT NOT NULL,
    "mappingVersion" INTEGER NOT NULL,
    "processVersion" INTEGER NOT NULL,
    "state" "EdiState" NOT NULL,
    "code" TEXT,
    "digest" TEXT NOT NULL,
    "contentDigest" TEXT,
    "summary" JSONB,
    "raw" TEXT,
    "rawExpiresAt" TIMESTAMP(3) NOT NULL,
    "operatorAuthId" TEXT NOT NULL,
    "saleId" TEXT,
    "purchaseId" TEXT,
    "invoiceId" TEXT,
    "packageId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "ackDueAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "edi_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edi_history" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "actorAuthId" TEXT,
    "relatedId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "edi_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edi_fixture_receipts" (
    "messageId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "transmissions" INTEGER NOT NULL DEFAULT 1,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "edi_fixture_receipts_pkey" PRIMARY KEY ("messageId")
);

-- CreateIndex
CREATE UNIQUE INDEX "edi_partners_id_businessId_key" ON "edi_partners"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "edi_partners_businessId_senderId_receiverId_key" ON "edi_partners"("businessId", "senderId", "receiverId");

-- CreateIndex
CREATE INDEX "edi_messages_businessId_partnerId_createdAt_idx" ON "edi_messages"("businessId", "partnerId", "createdAt");

-- CreateIndex
CREATE INDEX "edi_messages_partnerId_direction_kind_documentRef_state_idx" ON "edi_messages"("partnerId", "direction", "kind", "documentRef", "state");

-- CreateIndex
CREATE INDEX "edi_messages_rawExpiresAt_idx" ON "edi_messages"("rawExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "edi_messages_id_businessId_key" ON "edi_messages"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "edi_messages_partnerId_direction_controlId_key" ON "edi_messages"("partnerId", "direction", "controlId");

-- CreateIndex
CREATE INDEX "edi_history_messageId_occurredAt_idx" ON "edi_history"("messageId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "edi_fixture_receipts_messageId_businessId_key" ON "edi_fixture_receipts"("messageId", "businessId");

-- AddForeignKey
ALTER TABLE "edi_partners" ADD CONSTRAINT "edi_partners_id_businessId_fkey" FOREIGN KEY ("id", "businessId") REFERENCES "integration_queues"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_partners" ADD CONSTRAINT "edi_partners_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_mappings" ADD CONSTRAINT "edi_mappings_partnerId_businessId_fkey" FOREIGN KEY ("partnerId", "businessId") REFERENCES "edi_partners"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_messages" ADD CONSTRAINT "edi_messages_partnerId_businessId_fkey" FOREIGN KEY ("partnerId", "businessId") REFERENCES "edi_partners"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_messages" ADD CONSTRAINT "edi_messages_partnerId_businessId_mappingVersion_fkey" FOREIGN KEY ("partnerId", "businessId", "mappingVersion") REFERENCES "edi_mappings"("partnerId", "businessId", "version") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_messages" ADD CONSTRAINT "edi_messages_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_messages" ADD CONSTRAINT "edi_messages_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "purchases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_messages" ADD CONSTRAINT "edi_messages_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "issued_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_messages" ADD CONSTRAINT "edi_messages_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "warehouse_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_history" ADD CONSTRAINT "edi_history_messageId_businessId_fkey" FOREIGN KEY ("messageId", "businessId") REFERENCES "edi_messages"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edi_fixture_receipts" ADD CONSTRAINT "edi_fixture_receipts_messageId_businessId_fkey" FOREIGN KEY ("messageId", "businessId") REFERENCES "edi_messages"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "edi_partners" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "edi_mappings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "edi_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "edi_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "edi_fixture_receipts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "edi_partners" ADD CONSTRAINT "edi_partner_fixture_bounds" CHECK (
  "transport" = 'LOCAL_FIXTURE' AND "senderId" <> "receiverId" AND "ackSeconds" BETWEEN 5 AND 86400
);
ALTER TABLE "edi_messages" ADD CONSTRAINT "edi_messages_raw_size" CHECK (octet_length("raw") <= 48000);
