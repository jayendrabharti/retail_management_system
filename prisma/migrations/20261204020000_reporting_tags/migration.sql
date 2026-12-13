BEGIN;

-- CreateEnum
CREATE TYPE "ReportingTagTarget" AS ENUM ('CUSTOMER', 'VENDOR', 'ITEM', 'SALE', 'PURCHASE', 'FULFILLMENT_ORDER', 'REPLENISHMENT_ORDER', 'INVOICE', 'CREDIT');

-- CreateTable
CREATE TABLE "reporting_tag_categories" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "multiple" BOOLEAN NOT NULL DEFAULT false,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "targets" "ReportingTagTarget"[],

    CONSTRAINT "reporting_tag_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reporting_tag_values" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "reporting_tag_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reporting_tag_sets" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "target" "ReportingTagTarget" NOT NULL,
    "recordId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "selections" JSONB NOT NULL,

    CONSTRAINT "reporting_tag_sets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reporting_tag_revisions" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "setId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "selections" JSONB NOT NULL,
    "operationId" TEXT NOT NULL,
    "request" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reporting_tag_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reporting_return_credits" (
    "returnId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "currency" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedBy" TEXT NOT NULL,

    CONSTRAINT "reporting_return_credits_pkey" PRIMARY KEY ("returnId")
);

-- CreateIndex
CREATE UNIQUE INDEX "reporting_tag_categories_id_businessId_key" ON "reporting_tag_categories"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "reporting_tag_categories_businessId_nameKey_key" ON "reporting_tag_categories"("businessId", "nameKey");

-- CreateIndex
CREATE INDEX "reporting_tag_values_businessId_categoryId_idx" ON "reporting_tag_values"("businessId", "categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "reporting_tag_values_categoryId_nameKey_key" ON "reporting_tag_values"("categoryId", "nameKey");

-- CreateIndex
CREATE UNIQUE INDEX "reporting_tag_sets_id_businessId_key" ON "reporting_tag_sets"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "reporting_tag_sets_businessId_target_recordId_key" ON "reporting_tag_sets"("businessId", "target", "recordId");

-- CreateIndex
CREATE UNIQUE INDEX "reporting_tag_revisions_setId_version_key" ON "reporting_tag_revisions"("setId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "reporting_tag_revisions_businessId_operationId_key" ON "reporting_tag_revisions"("businessId", "operationId");

-- CreateIndex
CREATE INDEX "reporting_return_credits_businessId_recordedAt_idx" ON "reporting_return_credits"("businessId", "recordedAt");

-- CreateIndex
CREATE UNIQUE INDEX "reporting_return_credits_returnId_businessId_key" ON "reporting_return_credits"("returnId", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "Return_id_businessId_key" ON "Return"("id", "businessId");

-- AddForeignKey
ALTER TABLE "reporting_tag_categories" ADD CONSTRAINT "reporting_tag_categories_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reporting_tag_values" ADD CONSTRAINT "reporting_tag_values_categoryId_businessId_fkey" FOREIGN KEY ("categoryId", "businessId") REFERENCES "reporting_tag_categories"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reporting_tag_sets" ADD CONSTRAINT "reporting_tag_sets_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reporting_tag_revisions" ADD CONSTRAINT "reporting_tag_revisions_setId_businessId_fkey" FOREIGN KEY ("setId", "businessId") REFERENCES "reporting_tag_sets"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reporting_return_credits" ADD CONSTRAINT "reporting_return_credits_returnId_businessId_fkey" FOREIGN KEY ("returnId", "businessId") REFERENCES "Return"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "reporting_tag_categories" ADD CONSTRAINT "reporting_tag_targets_present" CHECK (targets IS NOT NULL AND cardinality(targets) > 0);
ALTER TABLE "reporting_tag_sets" ADD CONSTRAINT "reporting_tag_set_valid" CHECK ("version" > 0 AND jsonb_typeof(selections) = 'array');
ALTER TABLE "reporting_tag_revisions" ADD CONSTRAINT "reporting_tag_revision_valid" CHECK ("version" > 0 AND jsonb_typeof(selections) = 'array');
ALTER TABLE "reporting_return_credits" ADD CONSTRAINT "reporting_return_credit_positive" CHECK (amount > 0);

CREATE FUNCTION keep_reporting_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Reporting history is immutable';
END $$;
CREATE TRIGGER reporting_tag_revision_immutable BEFORE UPDATE OR DELETE ON "reporting_tag_revisions"
  FOR EACH ROW EXECUTE FUNCTION keep_reporting_history();
CREATE TRIGGER reporting_return_credit_immutable BEFORE UPDATE OR DELETE ON "reporting_return_credits"
  FOR EACH ROW EXECUTE FUNCTION keep_reporting_history();

ALTER TABLE "reporting_tag_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reporting_tag_values" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reporting_tag_sets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reporting_tag_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reporting_return_credits" ENABLE ROW LEVEL SECURITY;

COMMIT;
