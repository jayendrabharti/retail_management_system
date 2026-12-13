BEGIN;

CREATE TYPE "DocumentKind" AS ENUM ('SALES_ORDER', 'PURCHASE_ORDER', 'INVOICE', 'PACKING_SLIP', 'QUOTATION', 'SALES_RETURN');
CREATE TYPE "DocumentSource" AS ENUM ('SALE', 'PURCHASE', 'FULFILLMENT_ORDER', 'REPLENISHMENT_ORDER', 'QUOTATION', 'RETURN');

CREATE TABLE "document_templates" (
    "id" TEXT PRIMARY KEY,
    "businessId" TEXT NOT NULL,
    "kind" "DocumentKind" NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1 CHECK ("version" > 0),
    "settings" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "document_defaults" (
    "businessId" TEXT NOT NULL,
    "kind" "DocumentKind" NOT NULL,
    "templateId" TEXT NOT NULL,
    CONSTRAINT "document_defaults_pkey" PRIMARY KEY ("businessId", "kind")
);

CREATE TABLE "issued_documents" (
    "id" TEXT PRIMARY KEY,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "kind" "DocumentKind" NOT NULL,
    "sourceType" "DocumentSource" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "number" INTEGER NOT NULL CHECK ("number" > 0),
    "revision" INTEGER NOT NULL CHECK ("revision" > 0),
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedBy" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "request" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "replacesId" TEXT,
    CONSTRAINT "issued_documents_replacement_check" CHECK (("revision" = 1) = ("replacesId" IS NULL)),
    CONSTRAINT "issued_documents_source_check" CHECK (
        ("kind" = 'INVOICE' AND "sourceType" = 'SALE') OR
        ("kind" = 'SALES_ORDER' AND "sourceType" IN ('SALE', 'FULFILLMENT_ORDER')) OR
        ("kind" = 'PURCHASE_ORDER' AND "sourceType" IN ('PURCHASE', 'REPLENISHMENT_ORDER')) OR
        ("kind" = 'QUOTATION' AND "sourceType" = 'QUOTATION') OR
        ("kind" = 'SALES_RETURN' AND "sourceType" = 'RETURN')
    )
);

CREATE INDEX "document_templates_businessId_kind_name_idx" ON "document_templates"("businessId", "kind", "name");
CREATE UNIQUE INDEX "document_templates_id_businessId_kind_key" ON "document_templates"("id", "businessId", "kind");
CREATE INDEX "issued_documents_warehouseId_businessId_idx" ON "issued_documents"("warehouseId", "businessId");
CREATE UNIQUE INDEX "issued_documents_id_businessId_kind_sourceType_sourceId_key" ON "issued_documents"("id", "businessId", "kind", "sourceType", "sourceId");
CREATE UNIQUE INDEX "issued_documents_businessId_kind_number_key" ON "issued_documents"("businessId", "kind", "number");
CREATE UNIQUE INDEX "issued_documents_businessId_kind_sourceType_sourceId_revisi_key" ON "issued_documents"("businessId", "kind", "sourceType", "sourceId", "revision");
CREATE UNIQUE INDEX "issued_documents_businessId_operationId_key" ON "issued_documents"("businessId", "operationId");
CREATE UNIQUE INDEX "issued_document_single_replacement" ON "issued_documents"("replacesId") WHERE "replacesId" IS NOT NULL;

ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "document_defaults" ADD CONSTRAINT "document_defaults_templateId_businessId_kind_fkey" FOREIGN KEY ("templateId", "businessId", "kind") REFERENCES "document_templates"("id", "businessId", "kind") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "issued_documents" ADD CONSTRAINT "issued_documents_replacesId_businessId_kind_sourceType_sou_fkey" FOREIGN KEY ("replacesId", "businessId", "kind", "sourceType", "sourceId") REFERENCES "issued_documents"("id", "businessId", "kind", "sourceType", "sourceId") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION keep_issued_document_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Issued documents are immutable';
END $$;

CREATE TRIGGER issued_document_immutable BEFORE UPDATE OR DELETE ON "issued_documents"
  FOR EACH ROW EXECUTE FUNCTION keep_issued_document_snapshot();

CREATE TRIGGER warehouse_packing_slip_preserve BEFORE DELETE ON "warehouse_packing_slips"
  FOR EACH ROW EXECUTE FUNCTION keep_warehouse_packing_slip_snapshot();

-- Documents are served only through the server's scoped Prisma queries.
ALTER TABLE "document_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_defaults" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "issued_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "warehouse_packing_slips" ENABLE ROW LEVEL SECURITY;

COMMIT;
