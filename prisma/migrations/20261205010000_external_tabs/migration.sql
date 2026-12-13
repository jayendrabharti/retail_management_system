-- CreateEnum
CREATE TYPE "ExternalTabMode" AS ENUM ('LINK', 'EMBED');

-- CreateEnum
CREATE TYPE "ExternalTabCapability" AS ENUM ('VIEW', 'RECEIVE', 'PACK', 'TRANSFER');

-- CreateTable
CREATE TABLE "external_tabs" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "mode" "ExternalTabMode" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "allMembers" BOOLEAN NOT NULL DEFAULT false,
    "roles" "UserRole"[],
    "memberIds" TEXT[],
    "warehouseId" TEXT,
    "capability" "ExternalTabCapability",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "external_tabs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "external_tabs_businessId_removedAt_position_idx" ON "external_tabs"("businessId", "removedAt", "position");

-- AddForeignKey
ALTER TABLE "external_tabs" ADD CONSTRAINT "external_tabs_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_tabs" ADD CONSTRAINT "external_tabs_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "external_tabs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "external_tabs" ADD CONSTRAINT "external_tabs_scope_valid" CHECK (
  ("warehouseId" IS NULL) = ("capability" IS NULL)
);
ALTER TABLE "external_tabs" ADD CONSTRAINT "external_tabs_state_valid" CHECK (
  "position" > 0 AND "revision" > 0 AND ("removedAt" IS NULL OR NOT "enabled")
);

