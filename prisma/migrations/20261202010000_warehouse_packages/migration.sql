BEGIN;

-- CreateEnum
CREATE TYPE "WarehousePackageStatus" AS ENUM ('DRAFT', 'PACKED', 'SHIPPED', 'DELIVERED', 'CANCELLED');

-- CreateTable
CREATE TABLE "warehouse_packages" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "orderId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "status" "WarehousePackageStatus" NOT NULL DEFAULT 'DRAFT',
    "slipRevision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "warehouse_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_package_items" (
    "packageId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "delivered" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "warehouse_package_items_pkey" PRIMARY KEY ("packageId","lineId")
);

-- CreateTable
CREATE TABLE "warehouse_shipments" (
    "packageId" TEXT NOT NULL,
    "carrier" TEXT NOT NULL,
    "tracking" TEXT NOT NULL,
    "shippedOn" DATE NOT NULL,
    "lastDeliveryOn" DATE,

    CONSTRAINT "warehouse_shipments_pkey" PRIMARY KEY ("packageId")
);

-- CreateTable
CREATE TABLE "warehouse_packing_slips" (
    "packageId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "warehouse_packing_slips_pkey" PRIMARY KEY ("packageId","revision")
);

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_packages_number_key" ON "warehouse_packages"("number");

-- CreateIndex
CREATE INDEX "warehouse_packages_orderId_status_idx" ON "warehouse_packages"("orderId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_packages_id_orderId_key" ON "warehouse_packages"("id", "orderId");

-- CreateIndex
CREATE INDEX "warehouse_package_items_lineId_idx" ON "warehouse_package_items"("lineId");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_order_lines_id_orderId_key" ON "fulfillment_order_lines"("id", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_orders_id_businessId_warehouseId_key" ON "fulfillment_orders"("id", "businessId", "warehouseId");

-- AddForeignKey
ALTER TABLE "warehouse_packages" ADD CONSTRAINT "warehouse_packages_orderId_businessId_warehouseId_fkey" FOREIGN KEY ("orderId", "businessId", "warehouseId") REFERENCES "fulfillment_orders"("id", "businessId", "warehouseId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_package_items" ADD CONSTRAINT "warehouse_package_items_packageId_orderId_fkey" FOREIGN KEY ("packageId", "orderId") REFERENCES "warehouse_packages"("id", "orderId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_package_items" ADD CONSTRAINT "warehouse_package_items_lineId_orderId_fkey" FOREIGN KEY ("lineId", "orderId") REFERENCES "fulfillment_order_lines"("id", "orderId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_shipments" ADD CONSTRAINT "warehouse_shipments_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "warehouse_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_packing_slips" ADD CONSTRAINT "warehouse_packing_slips_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "warehouse_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "warehouse_packages" ADD CONSTRAINT "warehouse_package_slip_revision_check"
  CHECK ("slipRevision" >= 0 AND (status IN ('DRAFT', 'CANCELLED') OR "slipRevision" > 0));

ALTER TABLE "warehouse_package_items" ADD CONSTRAINT "warehouse_package_item_quantity_check"
  CHECK (quantity > 0 AND delivered >= 0 AND delivered <= quantity);

ALTER TABLE "warehouse_shipments" ADD CONSTRAINT "warehouse_shipment_dates_check"
  CHECK ("lastDeliveryOn" IS NULL OR "lastDeliveryOn" >= "shippedOn");

ALTER TABLE "warehouse_packing_slips" ADD CONSTRAINT "warehouse_packing_slip_revision_check"
  CHECK (revision > 0);

CREATE FUNCTION keep_warehouse_packing_slip_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Issued packing slips are immutable';
END $$;

CREATE TRIGGER warehouse_packing_slip_immutable BEFORE UPDATE ON "warehouse_packing_slips"
  FOR EACH ROW EXECUTE FUNCTION keep_warehouse_packing_slip_snapshot();

COMMIT;
