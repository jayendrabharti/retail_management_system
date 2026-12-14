-- CreateTable
CREATE TABLE "native_devices" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "installationId" UUID NOT NULL,
    "platform" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "native_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "native_push_subscriptions" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "deviceId" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "projectId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "native_push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "native_push_tickets" (
    "queueId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "native_push_tickets_pkey" PRIMARY KEY ("queueId","eventId")
);

-- CreateIndex
CREATE UNIQUE INDEX "native_devices_tokenHash_key" ON "native_devices"("tokenHash");

-- CreateIndex
CREATE INDEX "native_devices_userId_createdAt_idx" ON "native_devices"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "native_devices_userId_installationId_revokedAt_idx" ON "native_devices"("userId", "installationId", "revokedAt");

-- CreateIndex
CREATE INDEX "native_push_subscriptions_businessId_warehouseId_revokedAt_idx" ON "native_push_subscriptions"("businessId", "warehouseId", "revokedAt");

-- CreateIndex
CREATE INDEX "native_push_subscriptions_deviceId_revokedAt_idx" ON "native_push_subscriptions"("deviceId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "native_push_subscriptions_id_businessId_key" ON "native_push_subscriptions"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "native_push_tickets_ticketId_key" ON "native_push_tickets"("ticketId");

-- AddForeignKey
ALTER TABLE "native_devices" ADD CONSTRAINT "native_devices_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "native_push_subscriptions" ADD CONSTRAINT "native_push_subscriptions_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "native_devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "native_push_subscriptions" ADD CONSTRAINT "native_push_subscriptions_id_businessId_fkey" FOREIGN KEY ("id", "businessId") REFERENCES "integration_queues"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "native_push_subscriptions" ADD CONSTRAINT "native_push_subscriptions_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "native_push_tickets" ADD CONSTRAINT "native_push_tickets_queueId_businessId_fkey" FOREIGN KEY ("queueId", "businessId") REFERENCES "native_push_subscriptions"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "native_push_tickets" ADD CONSTRAINT "native_push_tickets_eventId_businessId_fkey" FOREIGN KEY ("eventId", "businessId") REFERENCES "integration_events"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "native_devices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "native_push_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "native_push_tickets" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "native_devices" ADD CONSTRAINT native_device_metadata_valid CHECK (
  "platform" IN ('android','ios') AND char_length("name") BETWEEN 1 AND 64
  AND "tokenHash" ~ '^[0-9a-f]{64}$' AND "expiresAt" > "createdAt"
);
CREATE UNIQUE INDEX native_devices_one_active_installation
  ON "native_devices" ("userId", "installationId") WHERE "revokedAt" IS NULL;
CREATE UNIQUE INDEX native_push_one_active_device
  ON "native_push_subscriptions" ("deviceId") WHERE "revokedAt" IS NULL;
CREATE UNIQUE INDEX native_push_one_active_token
  ON "native_push_subscriptions" ("token") WHERE "revokedAt" IS NULL;
