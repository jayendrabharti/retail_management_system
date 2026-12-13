-- AlterTable
ALTER TABLE "channel_inbox" ADD COLUMN     "providerSnapshot" JSONB,
ADD COLUMN     "providerUpdatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "sale_items" ADD COLUMN     "sourceAmounts" JSONB;

-- CreateTable
CREATE TABLE "shopify_sync" (
    "channelId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "watermark" TIMESTAMP(3),
    "windowFrom" TIMESTAMP(3),
    "windowEnd" TIMESTAMP(3),
    "cursor" TEXT,
    "pollVersion" INTEGER NOT NULL DEFAULT 0,
    "lastSweepAt" TIMESTAMP(3),
    "nextPollAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastPollAt" TIMESTAMP(3),
    "pollError" TEXT,
    "inventoryOn" BOOLEAN NOT NULL DEFAULT false,
    "shipmentsOn" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "shopify_sync_pkey" PRIMARY KEY ("channelId")
);

-- CreateTable
CREATE TABLE "shopify_shipments" (
    "channelId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "fulfillmentId" TEXT,
    "initialTracking" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shopify_shipments_pkey" PRIMARY KEY ("channelId","packageId")
);

-- CreateIndex
CREATE UNIQUE INDEX "shopify_sync_connectionId_key" ON "shopify_sync"("connectionId");

-- CreateIndex
CREATE INDEX "shopify_sync_nextPollAt_idx" ON "shopify_sync"("nextPollAt");

-- CreateIndex
CREATE UNIQUE INDEX "shopify_sync_channelId_businessId_key" ON "shopify_sync"("channelId", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "shopify_sync_connectionId_businessId_key" ON "shopify_sync"("connectionId", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "shopify_shipments_channelId_fulfillmentId_key" ON "shopify_shipments"("channelId", "fulfillmentId");

-- CreateIndex
CREATE INDEX "channel_inbox_channelId_externalOrderId_providerUpdatedAt_idx" ON "channel_inbox"("channelId", "externalOrderId", "providerUpdatedAt");

-- AddForeignKey
ALTER TABLE "shopify_sync" ADD CONSTRAINT "shopify_sync_channelId_businessId_fkey" FOREIGN KEY ("channelId", "businessId") REFERENCES "sales_channels"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shopify_sync" ADD CONSTRAINT "shopify_sync_connectionId_businessId_fkey" FOREIGN KEY ("connectionId", "businessId") REFERENCES "integration_connections"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shopify_shipments" ADD CONSTRAINT "shopify_shipments_channelId_businessId_fkey" FOREIGN KEY ("channelId", "businessId") REFERENCES "sales_channels"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "shopify_sync" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shopify_shipments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shopify_shipments" ADD CONSTRAINT "shopify_shipment_state" CHECK (
   ("state" = 'VERIFIED' AND "fulfillmentId" IS NOT NULL) OR ("state" IN ('SUBMITTING','REJECTED') AND "fulfillmentId" IS NULL)
);
