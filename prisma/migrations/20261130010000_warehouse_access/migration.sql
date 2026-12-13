BEGIN;
LOCK TABLE businesses, inventory, stock_movements IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE warehouses (
    id TEXT PRIMARY KEY,
    "businessId" TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE ON UPDATE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "warehouses_businessId_code_key" ON warehouses ("businessId", code);
CREATE UNIQUE INDEX "warehouses_id_businessId_key" ON warehouses (id, "businessId");
CREATE UNIQUE INDEX "business_users_id_businessId_key" ON business_users (id, "businessId");

CREATE TABLE warehouse_grants (
    "businessId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "canView" BOOLEAN NOT NULL DEFAULT false,
    "canReceive" BOOLEAN NOT NULL DEFAULT false,
    "canPack" BOOLEAN NOT NULL DEFAULT false,
    "canTransfer" BOOLEAN NOT NULL DEFAULT false,
    PRIMARY KEY ("warehouseId", "memberId"),
    CONSTRAINT "warehouse_grants_warehouseId_businessId_fkey" FOREIGN KEY ("warehouseId", "businessId") REFERENCES warehouses(id, "businessId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "warehouse_grants_memberId_businessId_fkey" FOREIGN KEY ("memberId", "businessId") REFERENCES business_users(id, "businessId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "warehouse_grants_memberId_idx" ON warehouse_grants ("memberId");

CREATE TABLE warehouse_backfill_audit (
    "businessId" TEXT PRIMARY KEY,
    "rowCount" BIGINT NOT NULL,
    quantity BIGINT NOT NULL,
    "reservedQty" BIGINT NOT NULL,
    "availableQty" BIGINT NOT NULL,
    "inconsistentRows" BIGINT NOT NULL,
    "crossBusinessRows" BIGINT NOT NULL,
    "movementCount" BIGINT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO warehouses (id, "businessId", code, name)
SELECT 'default:' || id, id, 'DEFAULT', 'Default warehouse' FROM businesses
ON CONFLICT ("businessId", code) DO NOTHING;

INSERT INTO warehouse_backfill_audit (
    "businessId", "rowCount", quantity, "reservedQty", "availableQty",
    "inconsistentRows", "crossBusinessRows", "movementCount"
)
SELECT b.id, COALESCE(s.rows, 0), COALESCE(s.quantity, 0), COALESCE(s.reserved, 0),
       COALESCE(s.available, 0), COALESCE(s.inconsistent, 0), COALESCE(s.cross_business, 0),
       COALESCE(m.movements, 0)
FROM businesses b
LEFT JOIN (
    SELECT i."businessId", COUNT(*) AS rows, SUM(i.quantity) AS quantity,
        SUM(i."reservedQty") AS reserved, SUM(i."availableQty") AS available,
        COUNT(*) FILTER (WHERE i.quantity::bigint - i."reservedQty" <> i."availableQty") AS inconsistent,
        COUNT(*) FILTER (WHERE p."businessId" <> i."businessId") AS cross_business
    FROM inventory i JOIN products p ON p.id = i."productId" GROUP BY i."businessId"
) s ON s."businessId" = b.id
LEFT JOIN (
    SELECT "businessId", COUNT(*) AS movements FROM stock_movements GROUP BY "businessId"
) m ON m."businessId" = b.id
ON CONFLICT ("businessId") DO NOTHING;

ALTER TABLE inventory ADD COLUMN "warehouseId" TEXT NOT NULL DEFAULT '';
ALTER TABLE stock_movements ADD COLUMN "warehouseId" TEXT NOT NULL DEFAULT '';
UPDATE inventory SET "warehouseId" = 'default:' || "businessId" WHERE "warehouseId" = '';
UPDATE stock_movements SET "warehouseId" = 'default:' || "businessId" WHERE "warehouseId" = '';

DO $$
DECLARE audit warehouse_backfill_audit%ROWTYPE;
        actual RECORD;
BEGIN
    FOR audit IN SELECT * FROM warehouse_backfill_audit LOOP
        SELECT COUNT(*) AS rows, COALESCE(SUM(quantity), 0) AS quantity,
               COALESCE(SUM("reservedQty"), 0) AS reserved, COALESCE(SUM("availableQty"), 0) AS available
        INTO actual FROM inventory WHERE "businessId" = audit."businessId"
            AND "warehouseId" = 'default:' || audit."businessId";
        IF (actual.rows, actual.quantity, actual.reserved, actual.available)
            IS DISTINCT FROM (audit."rowCount", audit.quantity, audit."reservedQty", audit."availableQty")
            OR audit."movementCount" <> (SELECT COUNT(*) FROM stock_movements
                WHERE "businessId" = audit."businessId" AND "warehouseId" = 'default:' || audit."businessId") THEN
            RAISE EXCEPTION 'Warehouse backfill reconciliation failed for business %', audit."businessId";
        END IF;
    END LOOP;
END $$;

ALTER TABLE inventory ADD CONSTRAINT "inventory_warehouseId_businessId_fkey"
    FOREIGN KEY ("warehouseId", "businessId") REFERENCES warehouses(id, "businessId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE stock_movements ADD CONSTRAINT "stock_movements_warehouseId_businessId_fkey"
    FOREIGN KEY ("warehouseId", "businessId") REFERENCES warehouses(id, "businessId") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "inventory_productId_warehouseId_key" ON inventory ("productId", "warehouseId");
DROP INDEX "inventory_productId_businessId_key";
CREATE INDEX "inventory_warehouseId_idx" ON inventory ("warehouseId");
CREATE INDEX "stock_movements_warehouseId_createdAt_idx" ON stock_movements ("warehouseId", "createdAt");

CREATE FUNCTION create_default_warehouse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO warehouses (id, "businessId", code, name)
    VALUES ('default:' || NEW.id, NEW.id, 'DEFAULT', 'Default warehouse')
    ON CONFLICT ("businessId", code) DO NOTHING;
    RETURN NEW;
END $$;
CREATE TRIGGER business_default_warehouse AFTER INSERT ON businesses
    FOR EACH ROW EXECUTE FUNCTION create_default_warehouse();

CREATE FUNCTION legacy_stock_warehouse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."warehouseId" = '' THEN
        NEW."warehouseId" := 'default:' || NEW."businessId";
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER inventory_default_warehouse BEFORE INSERT ON inventory
    FOR EACH ROW EXECUTE FUNCTION legacy_stock_warehouse();
CREATE TRIGGER movement_default_warehouse BEFORE INSERT ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION legacy_stock_warehouse();
COMMIT;
