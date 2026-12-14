/* eslint-disable @typescript-eslint/no-require-imports -- Install the local session before loading application TypeScript. */
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { before, after, test } = require("node:test");
const path = require("node:path");
const { openWorkspaceDatabase } = require("../scripts/workspace-services.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const session = require("./action-context.cjs");

let db, appDb, hooks, solver, setup, packing, orders;
before(async () => {
  db = await openWorkspaceDatabase();
  const mock = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({ "@/supabase/server": mock, "next/headers": mock, "next/cache": mock });
  appDb = require("../prisma/client.ts").default;
  solver = require("../lib/packing-plans/solver.ts");
  setup = require("../actions/packing-plans.ts");
  packing = require("../actions/packing.ts");
  orders = require("../actions/order-workflow.ts");
});
after(async () => {
  await Promise.all([db?.$disconnect(), appDb?.$disconnect()]);
  hooks?.deregister();
});

const product = (quantity, changes = {}) => ({
  lineId: "line-1", productId: "product-1", quantity, sku: "TEST-1", name: "Carton test product", issues: [],
  measurement: { version: 1, size: [80, 40, 30], massGrams: 100, rotation: "FIXED",
    fragile: false, noTopLoad: false, minimumPaddingMm: 0, ...changes },
});
const carton = (changes = {}) => ({
  id: randomUUID(), name: "Fixture carton", version: 1, enabled: true, size: [180, 100, 50],
  maxGrossGrams: 1000, tareGrams: 50, paddingGrams: 10, paddingMm: 5, supportsFragile: false, ...changes,
});
const manual = (unit, at, orientation = "LWH") => ({ lineId: "line-1", unit, at, orientation });
const onlyPlacements = (layout) => layout.placements.map(({ lineId, unit, orientation, at }) => ({ lineId, unit, orientation, at }));
function ok(response) {
  assert.equal(response.error, null);
  return response.data ?? response;
}

test("known fixtures fit deterministically, and alternatives sort by carton volume", () => {
  const items = [product(4)];
  const small = carton();
  const large = carton({ size: [240, 120, 60] });
  const first = solver.recommendLayouts(items, [large, small]);
  const repeat = solver.recommendLayouts(items, [small, large]);
  assert.deepEqual(first, repeat);
  assert.deepEqual(first.choices.map(({ box }) => box.id), [small.id, large.id]);
  const { layout } = first.choices[0];
  assert.deepEqual(layout.placements.map(({ at }) => at), [[5, 5, 5], [85, 5, 5], [5, 45, 5], [85, 45, 5]]);
  assert.deepEqual(layout.metrics, { itemGrams: 400, grossGrams: 460, volumePercent: 42.7, weightPercent: 46 });
  assert.deepEqual(solver.validateLayout(items, small, onlyPlacements(layout)).data, layout);
});

test("oversized, overweight, missing, fragile and prohibited-orientation cases report specific reasons", () => {
  const check = (item, box) => solver.recommendLayouts([item], [box]).choices[0].error?.code;
  assert.equal(check(product(1), carton({ size: [40, 40, 40] })), "OVERSIZED");
  assert.equal(check(product(2), carton({ maxGrossGrams: 250 })), "OVERWEIGHT");
  assert.equal(check(product(1), carton({ size: [50, 90, 40], paddingMm: 0 })), "ROTATION");
  assert.equal(check(product(1, { rotation: "UPRIGHT" }), carton({ size: [50, 90, 40], paddingMm: 0 })), undefined);
  assert.equal(check(product(1, { minimumPaddingMm: 7 }), carton()), "PADDING");
  assert.equal(check(product(1, { fragile: true }), carton()), "FRAGILE");
  assert.equal(solver.recommendLayouts([{ ...product(1), measurement: null }], [carton()]).error.code, "MEASUREMENT_REQUIRED");
  assert.equal(solver.recommendLayouts([product(41)], [carton()]).error.code, "QUANTITY_LIMIT");
});

test("manual validation rejects overlap, out of bounds, unsupported loads and missing or duplicate units", () => {
  const box = carton({ size: [100, 55, 90] });
  const items = [product(2)];
  const check = (rows, input = items) => solver.validateLayout(input, box, rows).error?.code;
  assert.equal(check([manual(1, [5, 5, 5]), manual(2, [6, 5, 5])]), "OVERLAP");
  assert.equal(check([manual(1, [0, 5, 5]), manual(2, [5, 5, 35])]), "OUT_OF_BOUNDS");
  assert.equal(check([manual(1, [5, 5, 5]), manual(2, [5, 5, 36])]), "UNSUPPORTED");
  assert.equal(check([manual(1, [5, 5, 5]), manual(2, [5, 5, 35])], [product(2, { noTopLoad: true })]), "TOP_LOAD");
  assert.equal(check([manual(1, [5, 5, 5])]), "UNIT_COUNT");
  assert.equal(check([manual(1, [5, 5, 5]), manual(1, [5, 5, 35])]), "UNIT_COUNT");
  assert.equal(check([manual(1, [5, 5, 5], "WLH"), manual(2, [5, 5, 35])]), "ROTATION");
  assert.equal(check([manual(1, [5, 5, 5]), manual(2, [5, 5, 35])]), undefined);
});

async function fixture() {
  const data = await seedWorkspaceFixtures(db, "packing-plan-" + randomUUID());
  const { id: businessId, productId } = data.businesses.a;
  const warehouseId = "default:" + businessId;
  session.setSession(data.users["owner-a"].userId, businessId);
  const order = ok(await orders.confirmFulfillmentOrderAction({
    warehouseId, operationId: randomUUID(), lines: [{ productId, quantity: 5 }],
  }));
  const line = await db.fulfillmentOrderLine.findFirstOrThrow({ where: { orderId: order.id, productId } });
  const draft = ok(await packing.createWarehousePackageAction({
    warehouseId, operationId: randomUUID(), orderId: order.id, lines: [{ lineId: line.id, quantity: 4 }],
  }));
  return { data, productId, lineId: line.id, orderId: order.id, businessId, warehouseId, packageId: draft.id };
}
const parcelScope = (ctx) => ({ businessId: ctx.businessId, warehouseId: ctx.warehouseId, packageId: ctx.packageId });
const setupScope = (ctx) => ({ businessId: ctx.businessId, warehouseId: ctx.warehouseId });
const measureInput = {
  length: "8", width: "4", height: "3", lengthUnit: "cm", mass: "0.100", massUnit: "kg", rotation: "FIXED",
  fragile: false, noTopLoad: false, minimumPaddingMm: 0,
};
const boxInput = {
  name: "Verified carton", enabled: true, length: "18", width: "10", height: "5", lengthUnit: "cm",
  capacity: "1", tare: "0.05", paddingMass: "0.01", massUnit: "kg", paddingMm: 5, supportsFragile: false,
};
const measure = (ctx, expectedVersion = 0, changes = {}, operationId = randomUUID()) => setup.saveProductPackingMeasurementAction({
  ...setupScope(ctx), operationId, expectedVersion, productId: ctx.productId, measurement: { ...measureInput, ...changes },
});
const saveBox = (ctx, changes = {}, existing) => setup.savePackingBoxAction({ ...setupScope(ctx), operationId: randomUUID(),
  boxId: existing?.id, expectedVersion: existing?.version ?? 0, definition: { ...boxInput, ...changes },
});
const current = (ctx, revision) => setup.getPackagePackingPlanAction({ ...parcelScope(ctx), revision }).then(ok);
const generate = (ctx) => setup.generatePackagePackingPlansAction(parcelScope(ctx)).then(ok);
const saveInput = (ctx, generated, boxId) => ({
  ...parcelScope(ctx), mode: "RECOMMENDED", boxId, expectedPlanRevision: generated.latestRevision,
  expectedInputHash: generated.hashes[boxId], operationId: randomUUID(),
});

test("authorized planning uses typed measurements, persists placements and invalidates them without stock effects", async () => {
  const ctx = await fixture();
  await db.product.update({ where: { id: ctx.productId }, data: { dimensions: "Unverified old carton", weight: "0.350" } });
  const catalog = ok(await setup.getPackingSetupAction(setupScope(ctx)));
  const old = catalog.products.find(({ id }) => id === ctx.productId);
  assert.match(old.issues.join(" "), /could not be parsed.*no recorded unit/);
  assert.equal((await generate(ctx)).error.code, "MEASUREMENT_REQUIRED");
  assert.match((await measure(ctx, 0, { mass: "0" })).error, /positive product mass/);
  const op = randomUUID();
  const measurementSaves = await Promise.all([measure(ctx, 0, {}, op), measure(ctx, 0, {}, op)]);
  assert.equal(measurementSaves.map(ok).filter(({ applied }) => applied).length, 1);
  const stored = await db.product.findUniqueOrThrow({ where: { id: ctx.productId }, include: { packingMeasurement: true } });
  assert.equal(stored.dimensions, "Unverified old carton");
  assert.equal(stored.weight.toFixed(3), "0.350");
  assert.equal(stored.packingMeasurement.massGrams, 100);
  assert.equal(stored.packingMeasurement.lengthMm, 80);
  const supported = ok(await saveBox(ctx)).id;
  ok(await saveBox(ctx, { name: "Too narrow", width: "3" }));
  assert.match((await saveBox(ctx, { name: "Too much padding", paddingMm: 25 })).error, /no usable box interior/);
  const stock = () => db.inventory.findUniqueOrThrow({ where: { productId_warehouseId: { productId: ctx.productId, warehouseId: ctx.warehouseId } } });
  const beforeStock = await stock();
  const moves = await db.stockMovement.count({ where: { businessId: ctx.businessId } });
  const transactions = await db.transaction.count({ where: { businessId: ctx.businessId } });

  const first = await generate(ctx);
  assert.equal(first.choices.find(({ box }) => box.id === supported).layout.placements.length, 4);
  assert.ok(first.choices.some((choice) => choice.error?.code === "OVERSIZED"));
  const request = saveInput(ctx, first, supported);
  const saved = await Promise.all([setup.savePackagePackingPlanAction(request), setup.savePackagePackingPlanAction(request)]);
  assert.equal(saved.map(ok).filter(({ applied }) => applied).length, 1);
  const read = await current(ctx);
  assert.equal(read.saved.stale, false);
  assert.equal(read.saved.snapshot.packageRevision, 1);
  assert.deepEqual(read.saved.snapshot.layout, first.choices.find(({ box }) => box.id === supported).layout);
  const placements = onlyPlacements(read.saved.snapshot.layout);
  const rejected = await setup.savePackagePackingPlanAction({ ...saveInput(ctx, await generate(ctx), supported), mode: "MANUAL",
    reason: "Verify overlap validation", placements: placements.map((row) => ({ ...row, at: placements[0].at })) });
  assert.match(rejected.error, /overlap/);
  ok(await setup.savePackagePackingPlanAction({ ...saveInput(ctx, await generate(ctx), supported), mode: "MANUAL",
    reason: "Shift on the floor for handling", placements: placements.map((row) => ({ ...row, at: [row.at[0], row.at[1] + 1, row.at[2]] })) }));
  assert.equal((await current(ctx)).saved.mode, "MANUAL");

  const edit = { warehouseId: ctx.warehouseId, packageId: ctx.packageId, change: "quantities", expectedRevision: 1,
    lines: [{ lineId: ctx.lineId, quantity: 2 }], operationId: randomUUID() };
  const edits = await Promise.all([packing.updateWarehousePackageAction(edit), packing.updateWarehousePackageAction({ ...edit, operationId: randomUUID() })]);
  assert.equal(edits.filter(({ applied }) => applied).length, 1);
  assert.match(edits.find(({ error }) => error).error, /changed/);
  const stale = await current(ctx);
  assert.equal(stale.contents.packageRevision, 2);
  assert.equal(stale.saved.stale, true);
  assert.equal(stale.saved.snapshot.layout.placements.length, 4);
  assert.equal((await current(ctx, 1)).saved.snapshot.packageRevision, 1);
  const staleWrite = await setup.savePackagePackingPlanAction({ ...saveInput(ctx, first, supported), expectedPlanRevision: stale.latestRevision });
  assert.match(staleWrite.error, /quantities, measurements or box settings changed/);
  ok(await setup.savePackagePackingPlanAction(saveInput(ctx, await generate(ctx), supported)));
  assert.equal((await current(ctx)).saved.snapshot.layout.placements.length, 2);
  ok(await measure(ctx, 1, { mass: "0.101" }));
  assert.equal((await current(ctx)).saved.stale, true);
  ok(await setup.savePackagePackingPlanAction(saveInput(ctx, await generate(ctx), supported)));
  const box = (await current(ctx)).boxes.find(({ id }) => id === supported);
  ok(await saveBox(ctx, { paddingMm: 4 }, box));
  assert.equal((await current(ctx)).saved.stale, true);

  const parcel = await db.warehousePackage.findUniqueOrThrow({ where: { id: ctx.packageId }, include: { shipment: true, slips: true } });
  assert.equal(parcel.status, "DRAFT");
  assert.equal(parcel.shipment, null);
  assert.deepEqual(parcel.slips, []);
  assert.deepEqual(await stock(), beforeStock);
  assert.equal(await db.stockMovement.count({ where: { businessId: ctx.businessId } }), moves);
  assert.equal(await db.transaction.count({ where: { businessId: ctx.businessId } }), transactions);
});

test("manual overrides preserve uncertainty and plan access is bound to active warehouse grants", async () => {
  const ctx = await fixture();
  const data = await current(ctx);
  ok(await setup.savePackagePackingPlanAction({ ...parcelScope(ctx), operationId: randomUUID(), expectedPlanRevision: 0,
    expectedInputHash: data.baseHash, mode: "UNVERIFIED", reason: "Physical trial with an irregular sample" }));
  const saved = (await current(ctx)).saved;
  assert.equal(saved.mode, "UNVERIFIED");
  assert.equal(saved.snapshot.layout, null);
  const wrong = await db.warehouse.create({ data: { businessId: ctx.businessId, name: "Other packing warehouse", code: "OTHER" } });
  assert.match((await setup.getPackagePackingPlanAction({ ...parcelScope(ctx), warehouseId: wrong.id })).error, /access denied/);
  const employee = ctx.data.users["employee-a"];
  session.setSession(employee.userId, ctx.businessId);
  assert.match((await setup.getPackagePackingPlanAction(parcelScope(ctx))).error, /access denied/);
  assert.match((await setup.getPackingSetupAction(setupScope(ctx))).error, /administrator/);
  const member = await db.businessUser.findUniqueOrThrow({ where: { businessId_userId: { businessId: ctx.businessId, userId: employee.id } } });
  await db.warehouseGrant.create({ data: { ...setupScope(ctx), memberId: member.id, canView: true } });
  assert.equal((await current(ctx)).saved.revision, 1);
  assert.match((await setup.generatePackagePackingPlansAction(parcelScope(ctx))).error, /access denied/);
  await db.warehouseGrant.update({ where: { warehouseId_memberId: { warehouseId: ctx.warehouseId, memberId: member.id } }, data: { canView: false } });
  assert.match((await setup.getPackagePackingPlanAction(parcelScope(ctx))).error, /access denied/);
  const foreign = ctx.data.businesses.b.id;
  session.setSession(ctx.data.users["owner-b"].userId, foreign);
  assert.match((await setup.getPackagePackingPlanAction(parcelScope(ctx))).error, /authorized business/);
  assert.match((await setup.getPackagePackingPlanAction({ ...parcelScope(ctx), businessId: foreign,
    warehouseId: "default:" + foreign })).error, /access denied/);
});
