BEGIN;

-- CreateEnum
CREATE TYPE "SaleLineMode" AS ENUM ('WAREHOUSE', 'DROPSHIP');

-- AlterTable
ALTER TABLE "purchases" ADD COLUMN     "warehouseId" TEXT;

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "shipTo" TEXT,
ADD COLUMN     "warehouseId" TEXT;

-- AlterTable
ALTER TABLE "sale_items" ADD COLUMN     "cancelledQuantity" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "fulfillmentLineId" TEXT,
ADD COLUMN     "fulfillmentMode" "SaleLineMode" NOT NULL DEFAULT 'WAREHOUSE';

-- CreateTable
CREATE TABLE "dropship_purchase_lines" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "saleItemId" TEXT NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "purchaseItemId" TEXT NOT NULL,
    "ordered" INTEGER NOT NULL,
    "confirmed" INTEGER NOT NULL DEFAULT 0,
    "released" INTEGER NOT NULL DEFAULT 0,
    "dispatched" INTEGER NOT NULL DEFAULT 0,
    "delivered" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "dropship_purchase_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_shipments" (
    "id" TEXT NOT NULL,
    "dropshipLineId" TEXT NOT NULL,
    "tracking" TEXT NOT NULL,
    "carrier" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "delivered" INTEGER NOT NULL DEFAULT 0,
    "shortQuantity" INTEGER NOT NULL DEFAULT 0,
    "dispatchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_shipments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dropship_purchase_lines_purchaseItemId_key" ON "dropship_purchase_lines"("purchaseItemId");

-- CreateIndex
CREATE INDEX "dropship_purchase_lines_saleItemId_idx" ON "dropship_purchase_lines"("saleItemId");

-- CreateIndex
CREATE INDEX "dropship_purchase_lines_purchaseId_idx" ON "dropship_purchase_lines"("purchaseId");

-- CreateIndex
CREATE UNIQUE INDEX "dropship_purchase_lines_purchaseItemId_purchaseId_key" ON "dropship_purchase_lines"("purchaseItemId", "purchaseId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_shipments_dropshipLineId_tracking_key" ON "supplier_shipments"("dropshipLineId", "tracking");

-- CreateIndex
CREATE INDEX "purchases_businessId_warehouseId_idx" ON "purchases"("businessId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_id_businessId_key" ON "purchases"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_items_id_purchaseId_key" ON "purchase_items"("id", "purchaseId");

-- CreateIndex
CREATE INDEX "sales_businessId_warehouseId_idx" ON "sales"("businessId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "sales_id_businessId_key" ON "sales"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "sale_items_fulfillmentLineId_key" ON "sale_items"("fulfillmentLineId");

-- CreateIndex
CREATE UNIQUE INDEX "sale_items_id_saleId_key" ON "sale_items"("id", "saleId");

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_fulfillmentLineId_fkey" FOREIGN KEY ("fulfillmentLineId") REFERENCES "fulfillment_order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dropship_purchase_lines" ADD CONSTRAINT "dropship_purchase_lines_saleId_businessId_fkey" FOREIGN KEY ("saleId", "businessId") REFERENCES "sales"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dropship_purchase_lines" ADD CONSTRAINT "dropship_purchase_lines_saleItemId_saleId_fkey" FOREIGN KEY ("saleItemId", "saleId") REFERENCES "sale_items"("id", "saleId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dropship_purchase_lines" ADD CONSTRAINT "dropship_purchase_lines_purchaseId_businessId_fkey" FOREIGN KEY ("purchaseId", "businessId") REFERENCES "purchases"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dropship_purchase_lines" ADD CONSTRAINT "dropship_purchase_lines_purchaseItemId_purchaseId_fkey" FOREIGN KEY ("purchaseItemId", "purchaseId") REFERENCES "purchase_items"("id", "purchaseId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_shipments" ADD CONSTRAINT "supplier_shipments_dropshipLineId_fkey" FOREIGN KEY ("dropshipLineId") REFERENCES "dropship_purchase_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE sale_items ADD CONSTRAINT mixed_sale_cancelled_qty_check
  CHECK (("cancelledQuantity" = 0 OR ("cancelledQuantity" > 0 AND "cancelledQuantity" <= quantity))
    AND ("fulfillmentMode" <> 'DROPSHIP' OR "fulfillmentLineId" IS NULL));
ALTER TABLE dropship_purchase_lines ADD CONSTRAINT supplier_line_qty_check
  CHECK (ordered > 0 AND released >= 0 AND delivered >= 0 AND delivered <= dispatched
    AND dispatched <= confirmed AND confirmed::bigint + released <= ordered);
ALTER TABLE supplier_shipments ADD CONSTRAINT supplier_shipment_qty_check
  CHECK (quantity > 0 AND delivered >= 0 AND "shortQuantity" >= 0
    AND delivered::bigint + "shortQuantity" <= quantity);

CREATE FUNCTION check_dropship_document_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM sales s
    JOIN sale_items si ON si."saleId" = s.id
    JOIN purchases p ON p."businessId" = s."businessId" AND p."warehouseId" = s."warehouseId"
    JOIN purchase_items pi ON pi."purchaseId" = p.id AND pi."productId" = si."productId"
    WHERE s.id = NEW."saleId" AND p.id = NEW."purchaseId" AND s."businessId" = NEW."businessId"
      AND si.id = NEW."saleItemId" AND pi.id = NEW."purchaseItemId"
      AND si."fulfillmentMode" = 'DROPSHIP' AND pi.quantity = NEW.ordered
  ) THEN
    RAISE EXCEPTION 'Dropship line requires matching scoped sale and purchase documents';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dropship_document_link_guard BEFORE INSERT OR UPDATE OF
  "businessId", "saleId", "saleItemId", "purchaseId", "purchaseItemId", ordered ON dropship_purchase_lines
  FOR EACH ROW EXECUTE FUNCTION check_dropship_document_link();

COMMIT;
