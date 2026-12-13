const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { promisify } = require("node:util");
const path = require("node:path");
const { before, after, test } = require("node:test");
const { openWorkspaceDatabase } = require("../scripts/workspace-services.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const session = require("./action-context.cjs");

const workspace = path.resolve(__dirname, "..");
const run = promisify(execFile);
let db, appDb, hooks, actions, packing, download, fixture, businessId, warehouseId, productId;

before(async () => {
  db = await openWorkspaceDatabase();
  const mock = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({
    "@/supabase/server": mock, "next/headers": mock, "next/cache": mock,
    "./business-access": path.join(workspace, "lib", "business-access.ts"),
  });
  appDb = require("../prisma/client.ts").default;
  actions = require("../actions/channels.ts");
  packing = require("../actions/packing.ts");
  download = require("../app/(main)/bills/channels/[channelId]/exports/[jobId]/route.ts").GET;
});

after(async () => {
  await Promise.all([db?.$disconnect(), appDb?.$disconnect()]);
  hooks?.deregister();
});

async function setup() {
  fixture = await seedWorkspaceFixtures(db, "channels-" + randomUUID());
  businessId = fixture.businesses.a.id;
  warehouseId = "default:" + businessId;
  productId = fixture.businesses.a.productId;
  owner();
}
function owner() { session.setSession(fixture.users["owner-a"].userId, businessId); }
const worker = () => run(process.execPath, ["scripts/channel-worker.cjs", "--once", "--business", businessId], { cwd: workspace, timeout: 20000 });
const scope = (channelId) => ({ businessId, channelId });
function event({ id = "source-order", revision = 1, eventId = randomUUID(), status = "CONFIRMED", qty = 2, sku = "SKU-A", locationId = "WEB", currency = "INR" } = {}) {
  return {
    version: 1, eventId, orderId: id, revision, status,
    ...(status === "CANCELLED" ? {} : { order: {
      locationId, currency, orderedAt: "2026-12-04T10:15:00+05:30", shippingAmount: "10.00",
      declaredTotal: (qty * 94.5 + 10).toFixed(2),
      shipping: { name: "Fixture Recipient", line1: "1 Fixture Lane", city: "Fixture City", postalCode: "000000", country: "India" },
      lines: [{ lineId: "line-1", sku, quantity: qty, unitPrice: "100.00", taxRate: "5", discountRate: "10" }],
    } }),
  };
}
const send = (channelId, value) => actions.submitChannelEventAction({ ...scope(channelId), json: JSON.stringify(value) });
function ok(result) { assert.equal(result.error, null); return result.data; }
const get = (channelId, id = "source-order") => db.channelOrder.findUniqueOrThrow({
  where: { channelId_externalOrderId: { channelId, externalOrderId: id } },
  include: { sale: { include: { items: true, transactions: true } }, order: { include: { lines: true } } },
});
const currentStock = () => db.inventory.findUniqueOrThrow({ where: { productId_warehouseId: { productId, warehouseId } } });

async function mapSku(id, externalSku = "SKU-A") {
  ok(await actions.saveChannelMappingAction({ ...scope(id), type: "SKU", externalSku, productId }));
}
async function mapLocation(id, externalLocationId = "WEB", buffer = 0, quota = null) {
  ok(await actions.saveChannelMappingAction({ ...scope(id), type: "LOCATION", externalLocationId, warehouseId, buffer, quota }));
}
async function channel({ key = "shop-a", mapped = true, buffer = 0, quota = null } = {}) {
  const { id } = ok(await actions.saveChannelAction({
    businessId, requestId: randomUUID(), name: "Fixture " + key, key, customerId: fixture.businesses.a.customerId,
  }));
  if (mapped) { await mapSku(id); await mapLocation(id, "WEB", buffer, quota); }
  return id;
}
async function pack(order, quantity) {
  const created = await packing.createWarehousePackageAction({
    warehouseId, orderId: order.id, lines: [{ lineId: order.lines[0].id, quantity }], operationId: randomUUID(),
  });
  assert.equal(created.error, null);
  const result = await packing.updateWarehousePackageAction({ warehouseId, packageId: created.id, operationId: randomUUID(), change: "pack" });
  assert.equal(result.error, null);
  return created.id;
}

async function ship(packageId) {
  return packing.updateWarehousePackageAction({
    warehouseId, packageId, operationId: randomUUID(), change: "ship", carrier: "Fixture carrier", tracking: "LOCAL-123", shippedOn: "2026-12-04",
  });
}

test("preview, duplicate/concurrent events and source revisions use one sale, allocation and receivable", async () => {
  await setup();
  const id = await channel();
  const sample = event();
  const preview = ok(await actions.previewChannelAction({ ...scope(id), json: JSON.stringify(sample) }));
  assert.equal(preview.total, "199.00");
  assert.equal(await db.channelInbox.count({ where: { channelId: id } }), 0);
  const concurrent = await Promise.all([send(id, sample), send(id, sample), send(id, { ...sample, eventId: randomUUID() })]);
  assert.equal(new Set(concurrent.map((entry) => ok(entry).id)).size, 2);
  assert.equal(await db.channelOrder.count({ where: { channelId: id } }), 1);
  let linked = await get(id);
  assert.equal(linked.sale.transactions.length, 1);
  assert.equal(linked.sale.totalAmount.toFixed(2), "199.00");
  assert.equal(linked.sale.discountAmount.toFixed(2), "20.00");
  assert.equal(linked.sale.taxAmount.toFixed(2), "9.00");
  assert.equal(linked.sale.shippingAmount.toFixed(2), "10.00");
  assert.match(linked.sale.shipTo, /Fixture Recipient/);
  assert.equal(linked.sale.saleDate.toISOString(), "2026-12-04T04:45:00.000Z");
  assert.equal(linked.order.lines[0].allocated, 2);
  assert.equal((await currentStock()).quantity, 10);
  assert.equal((await currentStock()).reservedQty, 4);
  assert.match((await send(id, { ...sample, status: "CANCELLED", order: undefined })).error, /event ID/);
  const saleId = linked.sale.id;
  assert.equal(ok(await send(id, event({ revision: 2, qty: 1 }))).status, "APPLIED");
  linked = await get(id);
  assert.equal(linked.sale.id, saleId);
  assert.equal(linked.order.lines[0].cancelled, 1);
  assert.equal(linked.order.lines[0].allocated, 1);
  assert.equal(linked.sale.totalAmount.toFixed(2), "104.50");
  assert.equal(linked.sale.transactions.length, 2);
  assert.equal(await db.integrationEvent.count({ where: { businessId, orderId: linked.order.id, type: "order.confirmed" } }), 1);
});

test("business, SKU, location, status and currency checks produce recoverable inbox entries", async () => {
  await setup();
  const id = await channel({ mapped: false });
  const first = ok(await send(id, event({ status: "READY-TO-SHIP" })));
  assert.equal(first.code, "STATUS");
  ok(await actions.saveChannelMappingAction({ ...scope(id), type: "STATUS", sourceStatus: "READY-TO-SHIP", status: "CONFIRMED" }));
  const retry = (row = first) => actions.changeChannelInboxAction({ ...scope(id), id: row.id, action: "RETRY" });
  assert.equal(ok(await retry()).status, "EXCEPTION");
  await mapLocation(id);
  assert.equal(ok(await retry()).status, "EXCEPTION");
  await mapSku(id);
  assert.equal(ok(await retry()).status, "APPLIED");
  assert.equal((await get(id)).sale.items[0].productId, productId);
  const currency = ok(await send(id, event({ id: "currency-review", currency: "USD" })));
  assert.equal(currency.code, "CURRENCY");
  assert.equal(ok(await send(id, event({ id: "currency-review", revision: 2 }))).status, "APPLIED");
  assert.equal(ok(await retry(currency)).status, "IGNORED");
  session.setSession(fixture.users["employee-a"].userId, businessId);
  assert.match((await actions.getChannelSettingsAction({ businessId, channelId: id })).error, /administrator/);
  assert.match((await send(id, event())).error, /administrator/);
  const foreign = fixture.businesses.b.id;
  session.setSession(fixture.users["owner-b"].userId, foreign);
  assert.match((await actions.getChannelSettingsAction({ businessId: foreign, channelId: id })).error, /access denied/);
  assert.match((await actions.changeChannelInboxAction({ businessId: foreign, channelId: id, id: first.id, action: "RETRY" })).error, /access denied/);
  owner();
  assert.match((await actions.saveChannelMappingAction({ ...scope(id), type: "LOCATION", externalLocationId: "FOREIGN",
    warehouseId: "default:" + foreign, buffer: 0, quota: null })).error, /access denied/);
});

test("shipment exports use local fulfillment and delayed revisions cannot change dispatched units", async () => {
  await setup();
  const id = await channel();
  const sample = event({ revision: 2, qty: 3 });
  assert.equal(ok(await send(id, sample)).status, "APPLIED");
  const linked = await get(id);
  const packageId = await pack(linked.order, 3);
  assert.equal((await ship(packageId)).error, null);
  assert.equal(ok(await send(id, event({ revision: 1, qty: 1 }))).code, "STALE");
  assert.equal(ok(await send(id, { ...sample, revision: 3, eventId: randomUUID() })).code, "UNCHANGED");
  assert.equal(ok(await send(id, event({ revision: 4, qty: 1 }))).code, "FULFILLMENT_LOCKED");
  assert.equal((await get(id)).order.lines[0].fulfilled, 3);
  assert.equal((await currentStock()).quantity, 7);
  await worker();
  const job = await db.integrationJob.findFirstOrThrow({ where: { queueId: id, kind: "CHANNEL_SHIPMENT" } });
  assert.equal(job.resultCode, "FIXTURE_EXPORT_READY");
  const request = new Request("http://127.0.0.1:3000/bills/channels/fixture");
  const params = { params: Promise.resolve({ channelId: id, jobId: job.id }) };
  const result = await download(request, params);
  assert.equal(result.status, 200);
  assert.match(result.headers.get("Content-Disposition"), /attachment/);
  const exported = await result.json();
  assert.equal(exported.mode, "fixture");
  assert.equal(exported.data.tracking, "LOCAL-123");
  assert.equal(exported.data.items[0].shipped, 3);
  assert.equal(exported.data.externalOrderId, "source-order");
  assert.ok(!JSON.stringify(exported).includes("Fixture Recipient"));
  session.setSession(fixture.users["owner-b"].userId, fixture.businesses.b.id);
  assert.equal((await download(request, params)).status, 404);
});

test("competing channels serialize local stock and cancellation recomputes buffer and quota", async () => {
  await setup();
  const a = await channel({ buffer: 1, quota: 2 });
  const b = await channel({ key: "shop-b" });
  const results = await Promise.all([send(a, event({ qty: 6 })), send(b, event({ qty: 6 }))]);
  assert.ok(results.every((item) => ok(item).status === "APPLIED"));
  const [one, two] = await Promise.all([get(a), get(b)]);
  assert.notEqual(one.saleId, two.saleId);
  assert.equal(one.order.lines[0].allocated + two.order.lines[0].allocated, 8);
  assert.equal((await currentStock()).reservedQty, 10);
  assert.equal((await currentStock()).quantity, 10);
  await worker();
  const state = () => db.channelStock.findUniqueOrThrow({
    where: { channelId_externalSku_externalLocationId: { channelId: a, externalSku: "SKU-A", externalLocationId: "WEB" } },
  });
  assert.equal((await state()).quantity, 0);
  assert.equal(ok(await send(a, event({ revision: 2, status: "CANCELLED" }))).status, "APPLIED");
  assert.equal((await get(a)).sale.totalAmount.toFixed(2), "0.00");
  assert.equal((await get(b)).order.lines[0].allocated, 6);
  assert.equal((await currentStock()).availableQty, 2);
  assert.equal((await currentStock()).quantity, 10);
  await worker();
  assert.equal((await state()).quantity, 1);
  assert.equal((await state()).version, 2);
  assert.equal(await db.integrationJob.count({ where: { queueId: a, kind: "CHANNEL_INVENTORY", status: "SUCCEEDED" } }), 2);
});

test("pause preserves pending work, cancellation protects packed and shipped units, and a tombstone bars late creation", async () => {
  await setup();
  const id = await channel();
  ok(await actions.setChannelPausedAction({ ...scope(id), paused: true }));
  assert.equal(ok(await send(id, event({ qty: 8 }))).status, "PENDING");
  await worker();
  assert.equal(await db.channelOrder.count({ where: { channelId: id } }), 0);
  ok(await actions.setChannelPausedAction({ ...scope(id), paused: false }));
  await worker();
  const { order } = await get(id);
  assert.equal((await ship(await pack(order, 3))).error, null);
  const packed = await pack(order, 2);
  const cancellation = ok(await send(id, event({ revision: 2, status: "CANCELLED" })));
  assert.equal(cancellation.code, "PACKED_REMAINDER");
  let state = await get(id);
  assert.equal(state.order.lines[0].cancelled, 3);
  assert.equal(state.order.lines[0].fulfilled, 3);
  assert.equal(state.order.lines[0].allocated, 2);
  assert.match((await ship(packed)).error, /channel cancellation/);
  assert.equal((await packing.updateWarehousePackageAction({ warehouseId, packageId: packed, operationId: randomUUID(), change: "unpack" })).error, null);
  assert.equal(ok(await actions.changeChannelInboxAction({ ...scope(id), id: cancellation.id, action: "RETRY" })).status, "APPLIED");
  state = await get(id);
  assert.equal(state.order.lines[0].cancelled, 5);
  assert.equal(state.order.lines[0].fulfilled, 3);
  assert.equal(state.order.lines[0].allocated, 0);
  assert.equal(state.state, "CANCELLED");
  assert.equal(state.sale.totalAmount.toFixed(2), "293.50");
  assert.equal((await currentStock()).quantity, 7);
  assert.equal((await currentStock()).reservedQty, 2);

  assert.equal(ok(await send(id, event({ id: "late-order", revision: 4, status: "CANCELLED" }))).code, "TOMBSTONE");
  assert.equal(ok(await send(id, event({ id: "late-order", revision: 2 }))).code, "STALE");
  assert.equal((await get(id, "late-order")).saleId, null);
});

test("an unauthorized publication fails safely and an active administrator can retry it once", async () => {
  await setup();
  const id = await channel();
  assert.equal(ok(await actions.reconcileChannelAction(scope(id))).queued, 1);
  const replacement = fixture.users["employee-a"];
  await db.businessUser.update({
    where: { businessId_userId: { businessId, userId: replacement.id } }, data: { role: "BUSINESS_OWNER" },
  });
  await db.user.update({ where: { id: fixture.users["owner-a"].id }, data: { isActive: false } });
  await worker();
  const job = await db.integrationJob.findFirstOrThrow({ where: { queueId: id, kind: "CHANNEL_INVENTORY" } });
  assert.equal(job.status, "FAILED");
  assert.equal(job.resultCode, "ACCESS");
  session.setSession(replacement.userId, businessId);
  ok(await actions.saveChannelAction({ businessId, channelId: id, key: "shop-a", name: "Recovered fixture",
    requestId: randomUUID(), customerId: fixture.businesses.a.customerId }));
  const retry = () => actions.retryChannelPublicationAction({ ...scope(id), jobId: job.id, cycle: job.cycle });
  assert.equal((await Promise.all([retry(), retry()])).filter((entry) => ok(entry).queued).length, 1);
  await worker();
  const recovered = await db.integrationJob.findUniqueOrThrow({ where: { id: job.id } });
  assert.equal(recovered.eventId, job.eventId);
  assert.equal(recovered.status, "SUCCEEDED");
  assert.equal(recovered.resultCode, "FIXTURE_EXPORT_READY");
});
