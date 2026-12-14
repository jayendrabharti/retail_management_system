-- CreateEnum
CREATE TYPE "PackingRotation" AS ENUM ('FIXED', 'UPRIGHT', 'ANY');

-- CreateEnum
CREATE TYPE "PackingPlanMode" AS ENUM ('RECOMMENDED', 'MANUAL', 'UNVERIFIED');

-- AlterTable
ALTER TABLE "warehouse_packages" ADD COLUMN     "contentsRevision" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "product_packing_measurements" (
    "productId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "lengthMm" INTEGER NOT NULL,
    "widthMm" INTEGER NOT NULL,
    "heightMm" INTEGER NOT NULL,
    "massGrams" INTEGER NOT NULL,
    "rotation" "PackingRotation" NOT NULL,
    "fragile" BOOLEAN NOT NULL,
    "noTopLoad" BOOLEAN NOT NULL,
    "minimumPaddingMm" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_packing_measurements_pkey" PRIMARY KEY ("productId")
);

-- CreateTable
CREATE TABLE "packing_box_types" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lengthMm" INTEGER NOT NULL,
    "widthMm" INTEGER NOT NULL,
    "heightMm" INTEGER NOT NULL,
    "maxGrossGrams" INTEGER NOT NULL,
    "tareGrams" INTEGER NOT NULL,
    "paddingGrams" INTEGER NOT NULL,
    "paddingMm" INTEGER NOT NULL,
    "supportsFragile" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "packing_box_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "package_packing_plans" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "boxId" TEXT,
    "revision" INTEGER NOT NULL,
    "packageRevision" INTEGER NOT NULL,
    "mode" "PackingPlanMode" NOT NULL,
    "algorithmVersion" TEXT NOT NULL,
    "inputVersion" INTEGER NOT NULL,
    "inputHash" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reason" TEXT,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "package_packing_plans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "product_packing_measurements_productId_businessId_key" ON "product_packing_measurements"("productId", "businessId");

-- CreateIndex
CREATE INDEX "packing_box_types_businessId_warehouseId_enabled_idx" ON "packing_box_types"("businessId", "warehouseId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "packing_box_types_id_businessId_warehouseId_key" ON "packing_box_types"("id", "businessId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "packing_box_types_warehouseId_name_key" ON "packing_box_types"("warehouseId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "package_packing_plans_packageId_revision_key" ON "package_packing_plans"("packageId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_packages_id_businessId_warehouseId_key" ON "warehouse_packages"("id", "businessId", "warehouseId");

-- AddForeignKey
ALTER TABLE "product_packing_measurements" ADD CONSTRAINT "product_packing_measurements_productId_businessId_fkey" FOREIGN KEY ("productId", "businessId") REFERENCES "products"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packing_box_types" ADD CONSTRAINT "packing_box_types_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_packing_plans" ADD CONSTRAINT "package_packing_plans_packageId_businessId_warehouseId_fkey" FOREIGN KEY ("packageId", "businessId", "warehouseId") REFERENCES "warehouse_packages"("id", "businessId", "warehouseId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_packing_plans" ADD CONSTRAINT "package_packing_plans_boxId_businessId_warehouseId_fkey" FOREIGN KEY ("boxId", "businessId", "warehouseId") REFERENCES "packing_box_types"("id", "businessId", "warehouseId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "product_packing_measurements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "packing_box_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "package_packing_plans" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "warehouse_packages" ADD CONSTRAINT warehouse_package_contents_revision_positive CHECK ("contentsRevision" > 0);
ALTER TABLE "product_packing_measurements" ADD CONSTRAINT product_packing_measurements_bounds CHECK (
  "version" > 0 AND "lengthMm" BETWEEN 1 AND 3000 AND "widthMm" BETWEEN 1 AND 3000
  AND "heightMm" BETWEEN 1 AND 3000 AND "massGrams" BETWEEN 1 AND 1000000
  AND "minimumPaddingMm" BETWEEN 0 AND 500
);
ALTER TABLE "packing_box_types" ADD CONSTRAINT packing_box_types_bounds CHECK (
  "version" > 0 AND "lengthMm" BETWEEN 1 AND 3000 AND "widthMm" BETWEEN 1 AND 3000 AND "heightMm" BETWEEN 1 AND 3000
  AND "maxGrossGrams" BETWEEN 1 AND 1000000 AND "tareGrams" >= 0 AND "paddingGrams" >= 0
  AND ("tareGrams"::bigint + "paddingGrams") < "maxGrossGrams" AND "paddingMm" BETWEEN 0 AND 500
  AND "paddingMm" * 2 < LEAST("lengthMm", "widthMm", "heightMm")
);
ALTER TABLE "package_packing_plans" ADD CONSTRAINT package_packing_plans_integrity CHECK (
  "revision" > 0 AND "packageRevision" > 0 AND "inputVersion" > 0 AND "inputHash" ~ '^[0-9a-f]{64}$'
  AND (("mode" = 'RECOMMENDED' AND "boxId" IS NOT NULL AND "reason" IS NULL)
    OR ("mode" = 'MANUAL' AND "boxId" IS NOT NULL AND char_length(btrim("reason")) >= 3 AND "reason" IS NOT NULL)
    OR ("mode" = 'UNVERIFIED' AND char_length(btrim("reason")) >= 3 AND "reason" IS NOT NULL))
);

