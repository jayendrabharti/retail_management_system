-- CreateEnum
CREATE TYPE "IntegrationJobStatus" AS ENUM ('READY', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "integration_events" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "entityId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_queues" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "integration_queues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_subscriptions" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "eventTypes" TEXT[],
    "orderIdFilter" TEXT,
    "delaySeconds" INTEGER NOT NULL DEFAULT 0,
    "sealedSecret" JSONB NOT NULL,
    "operatorAuthId" TEXT NOT NULL,
    "alertEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_jobs" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "queueId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" "IntegrationJobStatus" NOT NULL DEFAULT 'READY',
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "leaseToken" TEXT,
    "cycle" INTEGER NOT NULL DEFAULT 1,
    "attemptsUsed" INTEGER NOT NULL DEFAULT 0,
    "resultCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_job_attempts" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "cycle" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "code" TEXT,
    "httpStatus" INTEGER,

    CONSTRAINT "integration_job_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "integration_events_businessId_occurredAt_idx" ON "integration_events"("businessId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "integration_events_id_businessId_key" ON "integration_events"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "integration_events_businessId_type_operationId_key" ON "integration_events"("businessId", "type", "operationId");

-- CreateIndex
CREATE INDEX "integration_queues_businessId_idx" ON "integration_queues"("businessId");

-- CreateIndex
CREATE UNIQUE INDEX "integration_queues_id_businessId_key" ON "integration_queues"("id", "businessId");

-- CreateIndex
CREATE INDEX "webhook_subscriptions_businessId_warehouseId_idx" ON "webhook_subscriptions"("businessId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_subscriptions_id_businessId_key" ON "webhook_subscriptions"("id", "businessId");

-- CreateIndex
CREATE INDEX "integration_jobs_status_nextRunAt_idx" ON "integration_jobs"("status", "nextRunAt");

-- CreateIndex
CREATE INDEX "integration_jobs_status_leaseUntil_idx" ON "integration_jobs"("status", "leaseUntil");

-- CreateIndex
CREATE INDEX "integration_jobs_businessId_queueId_createdAt_idx" ON "integration_jobs"("businessId", "queueId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "integration_jobs_queueId_eventId_kind_key" ON "integration_jobs"("queueId", "eventId", "kind");

-- CreateIndex
CREATE INDEX "integration_job_attempts_jobId_startedAt_idx" ON "integration_job_attempts"("jobId", "startedAt");

-- AddForeignKey
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_queues" ADD CONSTRAINT "integration_queues_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_id_businessId_fkey" FOREIGN KEY ("id", "businessId") REFERENCES "integration_queues"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_jobs" ADD CONSTRAINT "integration_jobs_queueId_businessId_fkey" FOREIGN KEY ("queueId", "businessId") REFERENCES "integration_queues"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_jobs" ADD CONSTRAINT "integration_jobs_eventId_businessId_fkey" FOREIGN KEY ("eventId", "businessId") REFERENCES "integration_events"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_job_attempts" ADD CONSTRAINT "integration_job_attempts_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "integration_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Keep webhook and queue data server-only if this schema is exposed through PostgREST.
ALTER TABLE "integration_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_queues" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_job_attempts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_delay_valid" CHECK ("delaySeconds" BETWEEN 0 AND 86400);
ALTER TABLE "integration_jobs" ADD CONSTRAINT "integration_job_lease_valid" CHECK (
    ("status" = 'RUNNING' AND "leaseToken" IS NOT NULL AND "leaseUntil" IS NOT NULL)
 OR ("status" <> 'RUNNING' AND "leaseToken" IS NULL AND "leaseUntil" IS NULL)
);

