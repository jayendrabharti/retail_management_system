-- Keep publication state apart from issued invoice snapshots protected by the existing trigger.
CREATE TABLE "portal_invoice_publications" (
  "documentId" TEXT NOT NULL,
  "publishedAt" TIMESTAMP(3) NOT NULL,
  "withdrawnAt" TIMESTAMP(3),
  "actorId" TEXT NOT NULL,
  CONSTRAINT "portal_invoice_publications_pkey" PRIMARY KEY ("documentId"),
  CONSTRAINT "portal_invoice_publications_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "issued_documents" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "portal_invoice_publications_publishedAt_idx" ON "portal_invoice_publications" ("publishedAt");
ALTER TABLE "portal_invoice_publications" ENABLE ROW LEVEL SECURITY;
