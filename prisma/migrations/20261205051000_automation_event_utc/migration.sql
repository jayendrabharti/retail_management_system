-- Integration timestamps are stored as UTC in timestamp-without-time-zone columns.
CREATE OR REPLACE FUNCTION seed_enqueue_event_automation() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE now_utc timestamp := clock_timestamp() AT TIME ZONE 'UTC';
BEGIN
    INSERT INTO "integration_jobs" ("id", "businessId", "queueId", "eventId", "kind", "nextRunAt", "createdAt")
    SELECT gen_random_uuid()::text, NEW."businessId", v."id", NEW."id", 'AUTOMATION_EVALUATE', now_utc, now_utc
    FROM "automation_versions" v
    JOIN "automation_rules" r ON r."id" = v."ruleId" AND r."businessId" = v."businessId"
        AND r."currentVersion" = v."version" AND r."state" = 'ENABLED'
    WHERE v."businessId" = NEW."businessId" AND v."warehouseId" = NEW."warehouseId" AND v."trigger" = NEW."type"
    ON CONFLICT ("queueId", "eventId", "kind") DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION seed_record_inventory_decrease() RETURNS trigger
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
    INSERT INTO "integration_events" ("id", "businessId", "warehouseId", "operationId", "type", "entityId", "orderId", "occurredAt", "payload")
    VALUES (event_id, NEW."businessId", NEW."warehouseId", event_id, 'inventory.decreased', NEW."productId", NEW."productId",
        clock_timestamp() AT TIME ZONE 'UTC', jsonb_build_object('previous', OLD."availableQty", 'available', NEW."availableQty"));
    RETURN NEW;
END;
$$;
