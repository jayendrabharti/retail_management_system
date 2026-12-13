-- CreateEnum
CREATE TYPE "AutomationState" AS ENUM ('DRAFT', 'ENABLED', 'DISABLED');

-- AlterTable
ALTER TABLE "businesses" ADD COLUMN     "timeZone" TEXT NOT NULL DEFAULT 'UTC';

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "administratorOnly" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "collectionReviewRequestedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "automation_rules" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "state" "AutomationState" NOT NULL DEFAULT 'DRAFT',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_versions" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "operatorAuthId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextRunAt" TIMESTAMP(3),

    CONSTRAINT "automation_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "automation_rules_businessId_state_idx" ON "automation_rules"("businessId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "automation_rules_id_businessId_key" ON "automation_rules"("id", "businessId");

-- CreateIndex
CREATE INDEX "automation_versions_businessId_warehouseId_trigger_idx" ON "automation_versions"("businessId", "warehouseId", "trigger");

-- CreateIndex
CREATE INDEX "automation_versions_nextRunAt_idx" ON "automation_versions"("nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "automation_versions_id_businessId_key" ON "automation_versions"("id", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "automation_versions_ruleId_version_key" ON "automation_versions"("ruleId", "version");

-- AddForeignKey
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_versions" ADD CONSTRAINT "automation_versions_ruleId_businessId_fkey" FOREIGN KEY ("ruleId", "businessId") REFERENCES "automation_rules"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_versions" ADD CONSTRAINT "automation_versions_id_businessId_fkey" FOREIGN KEY ("id", "businessId") REFERENCES "integration_queues"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_versions" ADD CONSTRAINT "automation_versions_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES "warehouses"("id", "businessId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "automation_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "automation_versions" ENABLE ROW LEVEL SECURITY;

-- Only domain events can trigger rules. Schedule and action records never fan out.
CREATE FUNCTION seed_enqueue_event_automation() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    INSERT INTO "integration_jobs" ("id", "businessId", "queueId", "eventId", "kind", "nextRunAt")
    SELECT gen_random_uuid()::text, NEW."businessId", v."id", NEW."id", 'AUTOMATION_EVALUATE', NEW."occurredAt"
    FROM "automation_versions" v
    JOIN "automation_rules" r ON r."id" = v."ruleId" AND r."businessId" = v."businessId"
        AND r."currentVersion" = v."version" AND r."state" = 'ENABLED'
    WHERE v."businessId" = NEW."businessId" AND v."warehouseId" = NEW."warehouseId" AND v."trigger" = NEW."type"
    ON CONFLICT ("queueId", "eventId", "kind") DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE TRIGGER seed_enqueue_event_automation
AFTER INSERT ON "integration_events"
FOR EACH ROW WHEN (NEW."type" IN (
    'inventory.decreased', 'order.confirmed', 'package.packed', 'package.shipped', 'package.delivered'
))
EXECUTE FUNCTION seed_enqueue_event_automation();

-- One event per committed decrease. Existing inventory rows need no backfill.
CREATE FUNCTION seed_record_inventory_decrease() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE event_id text;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "automation_versions" v
        JOIN "automation_rules" r ON r."id" = v."ruleId" AND r."businessId" = v."businessId"
            AND r."currentVersion" = v."version" AND r."state" = 'ENABLED'
        WHERE v."businessId" = NEW."businessId" AND v."warehouseId" = NEW."warehouseId"
          AND v."trigger" = 'inventory.decreased'
    ) THEN
        RETURN NEW;
    END IF;
    event_id := gen_random_uuid()::text;
    INSERT INTO "integration_events" ("id", "businessId", "warehouseId", "operationId", "type", "entityId", "orderId", "payload")
    VALUES (event_id, NEW."businessId", NEW."warehouseId", event_id, 'inventory.decreased', NEW."productId", NEW."productId",
        jsonb_build_object('previous', OLD."availableQty", 'available', NEW."availableQty"));
    RETURN NEW;
END;
$$;

CREATE TRIGGER seed_record_inventory_decrease
AFTER UPDATE OF "availableQty" ON "inventory"
FOR EACH ROW WHEN (NEW."availableQty" < OLD."availableQty")
EXECUTE FUNCTION seed_record_inventory_decrease();

