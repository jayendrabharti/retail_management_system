-- CreateEnum
CREATE TYPE "FinanceFormulaPurpose" AS ENUM ('DISCOUNT', 'OVERDUE_FEE');

-- AlterTable
ALTER TABLE "sale_items" ADD COLUMN     "formulaDiscountAmount" DECIMAL(12,2);

-- CreateTable
CREATE TABLE "finance_formulas" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "purpose" "FinanceFormulaPurpose" NOT NULL,
    "latestVersion" INTEGER NOT NULL DEFAULT 1,
    "activeVersion" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "finance_formulas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_formula_versions" (
    "id" TEXT NOT NULL,
    "formulaId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "definition" JSONB NOT NULL,
    "authorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "finance_formula_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_formula_applications" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "formulaVersionId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "saleItemId" TEXT,
    "period" TEXT,
    "purpose" "FinanceFormulaPurpose" NOT NULL,
    "inputs" JSONB NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "paidAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "source" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_formula_applications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "finance_formulas_id_businessId_key" ON "finance_formulas"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_formulas_businessId_warehouseId_purpose_key" ON "finance_formulas"("businessId", "warehouseId", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "finance_formula_versions_id_businessId_key" ON "finance_formula_versions"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_formula_versions_formulaId_version_key" ON "finance_formula_versions"("formulaId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "finance_formula_applications_saleItemId_key" ON "finance_formula_applications"("saleItemId");

-- CreateIndex
CREATE INDEX "finance_formula_applications_businessId_formulaVersionId_cr_idx" ON "finance_formula_applications"("businessId", "formulaVersionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "finance_formula_applications_saleItemId_saleId_key" ON "finance_formula_applications"("saleItemId", "saleId");

-- CreateIndex
CREATE UNIQUE INDEX "finance_formula_applications_saleId_period_key" ON "finance_formula_applications"("saleId", "period");

-- AddForeignKey
ALTER TABLE "finance_formulas" ADD CONSTRAINT "finance_formulas_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_formulas" ADD CONSTRAINT "finance_formulas_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_formula_versions" ADD CONSTRAINT "finance_formula_versions_formulaId_businessId_fkey" FOREIGN KEY ("formulaId", "businessId") REFERENCES "finance_formulas"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_formula_applications" ADD CONSTRAINT "finance_formula_applications_formulaVersionId_businessId_fkey" FOREIGN KEY ("formulaVersionId", "businessId") REFERENCES "finance_formula_versions"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_formula_applications" ADD CONSTRAINT "finance_formula_applications_saleId_businessId_fkey" FOREIGN KEY ("saleId", "businessId") REFERENCES "sales"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_formula_applications" ADD CONSTRAINT "finance_formula_applications_saleItemId_saleId_fkey" FOREIGN KEY ("saleItemId", "saleId") REFERENCES "sale_items"("id", "saleId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "finance_formulas" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "finance_formula_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "finance_formula_applications" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "finance_formulas" ADD CONSTRAINT finance_formulas_positive_version
CHECK ("latestVersion" > 0 AND ("activeVersion" IS NULL OR "activeVersion" BETWEEN 1 AND "latestVersion"));
ALTER TABLE "finance_formula_applications" ADD CONSTRAINT finance_formula_applications_kind_and_balance
CHECK ("amount" >= 0 AND "paidAmount" BETWEEN 0 AND "amount" AND (
    ("purpose" = 'DISCOUNT' AND "saleItemId" IS NOT NULL AND "period" IS NULL AND "paidAmount" = 0)
    OR ("purpose" = 'OVERDUE_FEE' AND "saleItemId" IS NULL AND "period" IS NOT NULL
        AND "period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "amount" > 0)
));

