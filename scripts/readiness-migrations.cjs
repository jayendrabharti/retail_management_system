const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { createDatabaseClient } = require("../prisma/connection.cjs");
const { openWorkspaceDatabase } = require("./workspace-services.cjs");

const root = path.resolve(__dirname, "..");
const schema = path.join(root, "prisma", "schema.prisma");
const migrations = path.join(root, "prisma", "migrations");
const firstEnhancement = "20261130010000_warehouse_access";
const migrationNames = fs.readdirSync(migrations, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  .map((entry) => entry.name).sort();
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const checksum = (rows) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");

function prisma(url, ...args) {
  execFileSync(process.execPath, [require.resolve("prisma/build/index.js"), ...args], {
    cwd: root, stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
  });
}

async function withDisposable(admin, scenario, audit) {
  const name = "seed_readiness_" + scenario + "_" + randomBytes(5).toString("hex");
  await admin.$executeRawUnsafe(`CREATE DATABASE ${quote(name)} TEMPLATE template0`);
  await admin.$executeRawUnsafe(`ALTER DATABASE ${quote(name)} SET seed.workspace = 'seed-readiness-v1'`);
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = "/" + name;
  const db = createDatabaseClient(url.toString());
  console.log("Disposable database:", name);
  try {
    const [destination] = await db.$queryRaw`SELECT current_database() AS name, current_setting('seed.workspace', true) AS marker`;
    assert.deepEqual(destination, { name, marker: "seed-readiness-v1" });
    const [state] = await db.$queryRaw`SELECT count(*)::integer AS tables FROM information_schema.tables WHERE table_schema = 'public'`;
    assert.equal(state.tables, 0);
    await audit(db, url.toString());
  } finally {
    await db.$disconnect();
  }
}

async function legacyColumns(db) {
  const columns = await db.$queryRaw`
    SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name <> '_prisma_migrations' ORDER BY table_name, ordinal_position
  `;
  const tables = Map.groupBy(columns, (row) => row.table);
  return [...tables].map(([table, rows]) => [table, rows.map((row) => row.column)]);
}

async function snapshot(db, projections) {
  const entries = [];
  for (const [table, columns] of projections) {
    const projection = columns.map(quote).join(", ");
    const rows = await db.$queryRawUnsafe(
      `SELECT value FROM (SELECT row_to_json(r)::text AS value FROM (SELECT ${projection} FROM public.${quote(table)}) r) result ORDER BY value COLLATE "C"`,
    );
    if (rows.length) entries.push([table, { rows: rows.length, sha256: checksum(rows) }]);
  }
  return Object.fromEntries(entries);
}

async function verifyMigrations(db, url) {
  const applied = await db.$queryRaw`
    SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY migration_name
  `;
  assert.deepEqual(applied.map(({ name }) => name), migrationNames);
  prisma(url, "migrate", "deploy");
  prisma(url, "migrate", "diff", "--from-config-datasource", "--to-schema", schema, "--exit-code");
}

async function rehearseRestore(admin, source, sourceUrl, staging) {
  const dump = path.join(staging, "legacy.dump");
  const sourceOptions = new URL(sourceUrl);
  const pgBin = process.env.SEED_PG_BIN ??
    (process.platform === "win32" ? "C:/Program Files/PostgreSQL/17/bin" : "");
  const fingerprint = async (db) => {
    const projections = await legacyColumns(db);
    return { projections, populatedTables: await snapshot(db, projections) };
  };
  const before = await fingerprint(source);
  const run = (tool, url, args) => {
    const destination = new URL(url);
    assert.equal(destination.host, "127.0.0.1:55439");
    assert.match(destination.pathname, /^\/seed_readiness_(legacy|restore)_[a-f0-9]{10}$/);
    const executable = tool + (process.platform === "win32" ? ".exe" : "");
    execFileSync(pgBin ? path.join(pgBin, executable) : executable, [
      "--host", destination.hostname, "--port", destination.port, "--username", destination.username,
      "--dbname", destination.pathname.slice(1), "--no-password", "--no-owner", "--no-privileges", ...args,
    ], { stdio: "inherit", env: { ...process.env, PGPASSWORD: decodeURIComponent(sourceOptions.password) } });
  };
  run("pg_dump", sourceUrl, ["--format=custom", "--file", dump]);
  await withDisposable(admin, "restore", async (target, targetUrl) => {
    run("pg_restore", targetUrl, ["--exit-on-error", dump]);
    await verifyMigrations(target, targetUrl);
    assert.deepEqual(await fingerprint(target), before, "Restore must preserve public tables and populated rows");
    const [identity] = await target.$queryRaw`SELECT current_database() AS name`;
    fs.writeFileSync(path.join(staging, "restore.json"), JSON.stringify({
      database: identity.name, tables: before.projections.length + 1, populatedTables: Object.keys(before.populatedTables).length,
      sha256: createHash("sha256").update(fs.readFileSync(dump)).digest("hex"),
    }, null, 2) + "\n");
    console.log("Restored and verified", before.projections.length + 1, "public tables including migration history.");
  });
}

async function main() {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && args[0] === "--backup"), "Use --backup or omit arguments");
  const admin = await openWorkspaceDatabase();
  try {
    const stagingRoot = path.join(root, ".workspace");
    fs.mkdirSync(stagingRoot, { recursive: true });
    const staging = fs.mkdtempSync(path.join(stagingRoot, "readiness-migrations-"));
    const stagedSchema = path.join(staging, "schema.prisma");
    const stagedMigrations = path.join(staging, "migrations");
    const stagedConfig = path.join(staging, "prisma.config.ts");
    fs.copyFileSync(schema, stagedSchema);
    fs.writeFileSync(stagedConfig, [
      "export default {",
      '  schema: "schema.prisma",',
      '  migrations: { path: "migrations" },',
      "  datasource: { url: process.env.DIRECT_URL },",
      "};",
    ].join("\n"));
    fs.mkdirSync(stagedMigrations);
    fs.copyFileSync(path.join(migrations, "migration_lock.toml"), path.join(stagedMigrations, "migration_lock.toml"));
    const legacy = migrationNames.slice(0, migrationNames.indexOf(firstEnhancement));
    assert.equal(legacy.length, 6);
    for (const name of legacy) fs.cpSync(path.join(migrations, name), path.join(stagedMigrations, name), { recursive: true });

    await withDisposable(admin, "empty", async (db, url) => {
      prisma(url, "migrate", "deploy");
      await verifyMigrations(db, url);
    });

    await withDisposable(admin, "legacy", async (db, url) => {
      prisma(url, "migrate", "deploy", "--config", stagedConfig);
      prisma(url, "db", "execute", "--config", stagedConfig, "--file", path.join(root, "tests", "fixtures", "readiness-legacy.sql"));
      const projections = await legacyColumns(db);
      const before = await snapshot(db, projections);
      assert.equal(Object.keys(before).length, 17);
      prisma(url, "migrate", "deploy");
      await verifyMigrations(db, url);
      assert.deepEqual(await snapshot(db, projections), before, "Legacy identifiers, money, and stock history must be preserved");
      const stock = await db.inventory.aggregate({ _sum: { quantity: true, reservedQty: true, availableQty: true, orderReservedQty: true } });
      assert.deepEqual(stock._sum, { quantity: 27, reservedQty: 7, availableQty: 19, orderReservedQty: 0 });
      assert.equal(await db.stockMovement.count(), 5);
      assert.equal(await db.fulfillmentOrder.count(), 0);
      assert.equal(await db.warehousePackage.count(), 0);
      const flags = await db.warehouseBackfillAudit.aggregate({ _sum: { inconsistentRows: true, crossBusinessRows: true } });
      assert.deepEqual(flags._sum, { inconsistentRows: 1n, crossBusinessRows: 0n });
      const warehouseIds = (await db.inventory.findMany({ select: { warehouseId: true }, orderBy: { warehouseId: "asc" } })).map((row) => row.warehouseId);
      assert.deepEqual(warehouseIds, ["default:legacy-a", "default:legacy-b"]);
      const summary = { legacyTables: before, stock: stock._sum, movements: 5, preservedDiscrepancies: 1, migrations: migrationNames.length };
      fs.writeFileSync(path.join(staging, "reconciliation.json"), JSON.stringify(summary, null, 2) + "\n");
      console.log("Reconciled legacy tables:", Object.entries(before).map(([table, { rows }]) => table + "=" + rows).join(", "));
      console.log("Stock on hand 27, reserved 7, available 19, order reserved 0, five movements. One legacy discrepancy preserved and flagged.");
      if (args.length) await rehearseRestore(admin, db, url, staging);
    });
    console.log("Readiness migrations passed. Disposable databases are retained for inspection.");
  } finally {
    await admin.$disconnect();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
