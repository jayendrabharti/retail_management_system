BEGIN;

-- CreateEnum
CREATE TYPE "IntegrationAuthMethod" AS ENUM ('API_KEY', 'DELEGATED');

-- CreateEnum
CREATE TYPE "IntegrationConnectionStatus" AS ENUM ('ACTIVE', 'PAUSED', 'AUTH_REQUIRED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "IntegrationHealth" AS ENUM ('UNCHECKED', 'HEALTHY', 'FAILED');

-- CreateTable
CREATE TABLE "integration_connections" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalAccountId" TEXT NOT NULL,
    "accountLabel" TEXT NOT NULL,
    "authMethod" "IntegrationAuthMethod" NOT NULL,
    "scopes" TEXT[],
    "status" "IntegrationConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "generation" INTEGER NOT NULL DEFAULT 1,
    "expiresAt" TIMESTAMP(3),
    "health" "IntegrationHealth" NOT NULL DEFAULT 'UNCHECKED',
    "lastCheckedAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "connectedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_credentials" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "sealed" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "erasedAt" TIMESTAMP(3),

    CONSTRAINT "integration_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_authorizations" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "initiatedBy" TEXT NOT NULL,
    "connectionId" TEXT,
    "targetGeneration" INTEGER,
    "accountHint" TEXT NOT NULL,
    "scopes" TEXT[],
    "stateHash" TEXT NOT NULL,
    "sealedState" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "integration_connections_businessId_status_idx" ON "integration_connections"("businessId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "integration_connections_id_businessId_key" ON "integration_connections"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "integration_connections_businessId_provider_externalAccount_key" ON "integration_connections"("businessId", "provider", "externalAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "integration_credentials_connectionId_businessId_key" ON "integration_credentials"("connectionId", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "integration_authorizations_stateHash_key" ON "integration_authorizations"("stateHash");

-- CreateIndex
CREATE INDEX "integration_authorizations_businessId_initiatedBy_expiresAt_idx" ON "integration_authorizations"("businessId", "initiatedBy", "expiresAt");

-- AddForeignKey
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_connectionId_businessId_fkey" FOREIGN KEY ("connectionId", "businessId") REFERENCES "integration_connections"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_authorizations" ADD CONSTRAINT "integration_authorizations_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_authorizations" ADD CONSTRAINT "integration_authorizations_connectionId_businessId_fkey" FOREIGN KEY ("connectionId", "businessId") REFERENCES "integration_connections"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connection_generation_valid" CHECK (generation > 0);
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credential_erasure_valid"
  CHECK (version > 0 AND (sealed IS NULL) = ("erasedAt" IS NOT NULL));
ALTER TABLE "integration_authorizations" ADD CONSTRAINT "integration_authorization_target_valid"
  CHECK (("connectionId" IS NULL) = ("targetGeneration" IS NULL));
ALTER TABLE "integration_authorizations" ADD CONSTRAINT "integration_authorization_consumed_valid"
  CHECK (("usedAt" IS NULL) <> ("sealedState" IS NULL));

ALTER TABLE "integration_connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_credentials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_authorizations" ENABLE ROW LEVEL SECURITY;

COMMIT;
