-- CreateEnum
CREATE TYPE "ChannelOrderState" AS ENUM ('OPEN', 'CANCEL_PENDING', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ChannelInboxStatus" AS ENUM ('PENDING', 'APPLIED', 'IGNORED', 'EXCEPTION', 'DISCARDED');

-- AlterTable
ALTER TABLE "integration_events" ADD COLUMN     "payload" JSONB;

-- CreateTable
CREATE TABLE "sales_channels" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "connectionId" TEXT,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "operatorAuthId" TEXT NOT NULL,
    "statusAliases" JSONB NOT NULL DEFAULT '{}',
    "reconciledAt" TIMESTAMP(3),
    "reconciliationError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_skus" (
    "channelId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "externalSku" TEXT NOT NULL,
    "productId" TEXT NOT NULL,

    CONSTRAINT "channel_skus_pkey" PRIMARY KEY ("channelId","externalSku")
);

-- CreateTable
CREATE TABLE "channel_locations" (
    "channelId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "externalLocationId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "buffer" INTEGER NOT NULL DEFAULT 0,
    "quota" INTEGER,

    CONSTRAINT "channel_locations_pkey" PRIMARY KEY ("channelId","externalLocationId")
);

-- CreateTable
CREATE TABLE "channel_orders" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "externalOrderId" TEXT NOT NULL,
    "externalLocationId" TEXT,
    "saleId" TEXT,
    "orderId" TEXT,
    "lastRevision" INTEGER NOT NULL,
    "lastDigest" TEXT NOT NULL,
    "snapshotDigest" TEXT,
    "sourceStatus" TEXT NOT NULL,
    "currency" TEXT,
    "state" "ChannelOrderState" NOT NULL DEFAULT 'OPEN',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_order_lines" (
    "orderLinkId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "saleItemId" TEXT NOT NULL,
    "externalLineId" TEXT NOT NULL,
    "externalSku" TEXT NOT NULL,

    CONSTRAINT "channel_order_lines_pkey" PRIMARY KEY ("orderLinkId","externalLineId")
);

-- CreateTable
CREATE TABLE "channel_inbox" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "externalEventId" TEXT NOT NULL,
    "externalOrderId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "ChannelInboxStatus" NOT NULL DEFAULT 'PENDING',
    "code" TEXT,
    "message" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "channel_inbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_stock" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "externalSku" TEXT NOT NULL,
    "externalLocationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_stock_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sales_channels_id_businessId_key" ON "sales_channels"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "sales_channels_businessId_key_key" ON "sales_channels"("businessId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "channel_skus_channelId_productId_key" ON "channel_skus"("channelId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_locations_channelId_warehouseId_key" ON "channel_locations"("channelId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_orders_saleId_key" ON "channel_orders"("saleId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_orders_orderId_key" ON "channel_orders"("orderId");

-- CreateIndex
CREATE INDEX "channel_orders_businessId_channelId_updatedAt_idx" ON "channel_orders"("businessId", "channelId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "channel_orders_channelId_externalOrderId_key" ON "channel_orders"("channelId", "externalOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_orders_saleId_businessId_key" ON "channel_orders"("saleId", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_orders_orderId_businessId_key" ON "channel_orders"("orderId", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_orders_id_saleId_key" ON "channel_orders"("id", "saleId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_order_lines_saleItemId_key" ON "channel_order_lines"("saleItemId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_order_lines_saleItemId_saleId_key" ON "channel_order_lines"("saleItemId", "saleId");

-- CreateIndex
CREATE INDEX "channel_inbox_status_receivedAt_idx" ON "channel_inbox"("status", "receivedAt");

-- CreateIndex
CREATE INDEX "channel_inbox_businessId_channelId_externalOrderId_idx" ON "channel_inbox"("businessId", "channelId", "externalOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_inbox_channelId_externalEventId_key" ON "channel_inbox"("channelId", "externalEventId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_stock_channelId_externalSku_externalLocationId_key" ON "channel_stock"("channelId", "externalSku", "externalLocationId");

-- AddForeignKey
ALTER TABLE "sales_channels" ADD CONSTRAINT "sales_channels_id_businessId_fkey" FOREIGN KEY ("id", "businessId") REFERENCES "integration_queues"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_channels" ADD CONSTRAINT "sales_channels_connectionId_businessId_fkey" FOREIGN KEY ("connectionId", "businessId") REFERENCES "integration_connections"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_channels" ADD CONSTRAINT "sales_channels_customerId_businessId_fkey" FOREIGN KEY ("customerId", "businessId") REFERENCES "parties"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_skus" ADD CONSTRAINT "channel_skus_channelId_businessId_fkey" FOREIGN KEY ("channelId", "businessId") REFERENCES "sales_channels"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_skus" ADD CONSTRAINT "channel_skus_productId_businessId_fkey" FOREIGN KEY ("productId", "businessId") REFERENCES "products"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_locations" ADD CONSTRAINT "channel_locations_channelId_businessId_fkey" FOREIGN KEY ("channelId", "businessId") REFERENCES "sales_channels"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_locations" ADD CONSTRAINT "channel_locations_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_orders" ADD CONSTRAINT "channel_orders_channelId_businessId_fkey" FOREIGN KEY ("channelId", "businessId") REFERENCES "sales_channels"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_orders" ADD CONSTRAINT "channel_orders_saleId_businessId_fkey" FOREIGN KEY ("saleId", "businessId") REFERENCES "sales"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_orders" ADD CONSTRAINT "channel_orders_orderId_businessId_fkey" FOREIGN KEY ("orderId", "businessId") REFERENCES "fulfillment_orders"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_order_lines" ADD CONSTRAINT "channel_order_lines_orderLinkId_saleId_fkey" FOREIGN KEY ("orderLinkId", "saleId") REFERENCES "channel_orders"("id", "saleId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_order_lines" ADD CONSTRAINT "channel_order_lines_saleItemId_saleId_fkey" FOREIGN KEY ("saleItemId", "saleId") REFERENCES "sale_items"("id", "saleId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_inbox" ADD CONSTRAINT "channel_inbox_channelId_businessId_fkey" FOREIGN KEY ("channelId", "businessId") REFERENCES "sales_channels"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_stock" ADD CONSTRAINT "channel_stock_channelId_businessId_fkey" FOREIGN KEY ("channelId", "businessId") REFERENCES "sales_channels"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "sales_channels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "channel_skus" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "channel_locations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "channel_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "channel_order_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "channel_inbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "channel_stock" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "channel_locations" ADD CONSTRAINT "channel_location_limits" CHECK ("buffer" >= 0 AND ("quota" IS NULL OR "quota" >= 0));
ALTER TABLE "channel_orders" ADD CONSTRAINT "channel_order_link_pair" CHECK (("saleId" IS NULL) = ("orderId" IS NULL));
