BEGIN;

-- CreateEnum
CREATE TYPE "OrderPaymentState" AS ENUM ('UNBILLED');

-- AlterTable
ALTER TABLE "inventory" ADD COLUMN     "orderReservedQty" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "fulfillment_orders" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "customerId" TEXT,
    "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "promisedOn" DATE,
    "payment" "OrderPaymentState" NOT NULL DEFAULT 'UNBILLED',

    CONSTRAINT "fulfillment_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fulfillment_order_lines" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "ordered" INTEGER NOT NULL,
    "cancelled" INTEGER NOT NULL DEFAULT 0,
    "fulfilled" INTEGER NOT NULL DEFAULT 0,
    "allocated" INTEGER NOT NULL DEFAULT 0,
    "onHold" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "fulfillment_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "replenishment_orders" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "supplierId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payment" "OrderPaymentState" NOT NULL DEFAULT 'UNBILLED',

    CONSTRAINT "replenishment_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "replenishment_order_lines" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "ordered" INTEGER NOT NULL,
    "received" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "replenishment_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_workflow_operations" (
    "businessId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "lineId" TEXT,
    "quantity" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "warehouse_workflow_operations_pkey" PRIMARY KEY ("businessId","operationId")
);

-- CreateTable
CREATE TABLE "order_allocation_events" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_allocation_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_orders_number_key" ON "fulfillment_orders"("number");

-- CreateIndex
CREATE INDEX "fulfillment_orders_businessId_warehouseId_number_idx" ON "fulfillment_orders"("businessId", "warehouseId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_orders_id_businessId_key" ON "fulfillment_orders"("id", "businessId");

-- CreateIndex
CREATE INDEX "fulfillment_order_lines_businessId_productId_idx" ON "fulfillment_order_lines"("businessId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_order_lines_orderId_productId_key" ON "fulfillment_order_lines"("orderId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "replenishment_orders_number_key" ON "replenishment_orders"("number");

-- CreateIndex
CREATE INDEX "replenishment_orders_businessId_warehouseId_number_idx" ON "replenishment_orders"("businessId", "warehouseId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "replenishment_orders_id_businessId_key" ON "replenishment_orders"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "replenishment_order_lines_orderId_productId_key" ON "replenishment_order_lines"("orderId", "productId");

-- CreateIndex
CREATE INDEX "warehouse_workflow_operations_businessId_warehouseId_kind_e_idx" ON "warehouse_workflow_operations"("businessId", "warehouseId", "kind", "entityId");

-- CreateIndex
CREATE INDEX "order_allocation_events_lineId_createdAt_id_idx" ON "order_allocation_events"("lineId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "products_id_businessId_key" ON "products"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "parties_id_businessId_key" ON "parties"("id", "businessId");

-- AddForeignKey
ALTER TABLE "fulfillment_orders" ADD CONSTRAINT "fulfillment_orders_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_orders" ADD CONSTRAINT "fulfillment_orders_customerId_businessId_fkey" FOREIGN KEY ("customerId", "businessId") REFERENCES "parties"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_order_lines" ADD CONSTRAINT "fulfillment_order_lines_orderId_businessId_fkey" FOREIGN KEY ("orderId", "businessId") REFERENCES "fulfillment_orders"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_order_lines" ADD CONSTRAINT "fulfillment_order_lines_productId_businessId_fkey" FOREIGN KEY ("productId", "businessId") REFERENCES "products"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "replenishment_orders" ADD CONSTRAINT "replenishment_orders_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "replenishment_orders" ADD CONSTRAINT "replenishment_orders_supplierId_businessId_fkey" FOREIGN KEY ("supplierId", "businessId") REFERENCES "parties"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "replenishment_order_lines" ADD CONSTRAINT "replenishment_order_lines_orderId_businessId_fkey" FOREIGN KEY ("orderId", "businessId") REFERENCES "replenishment_orders"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "replenishment_order_lines" ADD CONSTRAINT "replenishment_order_lines_productId_businessId_fkey" FOREIGN KEY ("productId", "businessId") REFERENCES "products"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_workflow_operations" ADD CONSTRAINT "warehouse_workflow_operations_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_allocation_events" ADD CONSTRAINT "order_allocation_events_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "fulfillment_order_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The new counters start at zero. Leaving the zero branch unrestricted
-- preserves older inventory that allowed negative or unreconciled stock.
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_order_reserve_consistency" CHECK (
    "orderReservedQty" = 0 OR (
        "orderReservedQty" > 0 AND "reservedQty" >= "orderReservedQty"
        AND quantity >= "reservedQty" AND "availableQty" = quantity::bigint - "reservedQty"
    )
);
ALTER TABLE "fulfillment_order_lines" ADD CONSTRAINT "fulfillment_line_quantity_consistency" CHECK (
    ordered > 0 AND cancelled >= 0 AND fulfilled >= 0 AND allocated >= 0
    AND cancelled::bigint + fulfilled + allocated <= ordered
);
ALTER TABLE "replenishment_order_lines" ADD CONSTRAINT "replenishment_line_quantity_consistency" CHECK (
    ordered > 0 AND received >= 0 AND received <= ordered
);

COMMIT;
