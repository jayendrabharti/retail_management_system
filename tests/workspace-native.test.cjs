/* eslint-disable @typescript-eslint/no-require-imports -- Exercise TypeScript route handlers through the same isolated workspace harness as the web station. */
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { before, after, test } = require("node:test");
const path = require("node:path");
const { openWorkspaceDatabase } = require("../scripts/workspace-services.cjs");
const { seedAuthIdentities, seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const staffCookie = require("./action-context.cjs");

const base = "http://127.0.0.1:3000/api/native/v1/";
let db, appDb, hooks, routes, staffWarehouse, enrollDevice, confirm, createNativePushHandlers, runNextIntegrationJob, appendIntegrationEvent;

before(async () => {
  db = await openWorkspaceDatabase();
  const mock = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({ "@/supabase/server": mock, "next/headers": mock, "next/cache": mock });
  appDb = require("../prisma/client.ts").default;
  routes = {
    auth: require("../app/api/native/v1/auth/route.ts"),
    devices: require("../app/api/native/v1/devices/route.ts"),
    warehouse: require("../app/api/native/v1/warehouse/route.ts"),
  };
  staffWarehouse = require("../app/api/staff/warehouse/route.ts");
  ({ enrollDevice } = require("../lib/native/devices.ts"));
  ({ confirmFulfillmentOrderAction: confirm } = require("../actions/order-workflow.ts"));
  ({ createNativePushHandlers } = require("../lib/native/push-worker.ts"));
  ({ runNextIntegrationJob } = require("../lib/integration-worker.ts"));
  ({ appendIntegrationEvent } = require("../lib/integration-events.ts"));
});
after(async () => {
  await Promise.all([db?.$disconnect(), appDb?.$disconnect()]);
  hooks?.deregister();
});

async function call(route, { token, query, body } = {}) {
  const method = body ? "POST" : "GET";
  const url = new URL(route, base);
  if (query) url.search = new URLSearchParams(query).toString();
  const response = await routes[route][method](new Request(url, { method, headers: {
    ...(token ? { Authorization: "Bearer " + token } : {}),
    ...(body ? { "Content-Type": "application/json" } : {}),
  }, body: body && JSON.stringify(body) }));
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("x-api-version"), "1");
  assert.equal(response.headers.get("set-cookie"), null);
  return { status: response.status, body: await response.json() };
}
const install = (name, installationId = randomUUID()) => ({ installationId, name, platform: "android" });
const appSession = (fixture, user = "employee-a", input = install("Native fixture Android")) => enrollDevice(db, fixture.seed.users[user].userId, input);
const read = (ctx, query = {}, token = ctx.session.token) => call("warehouse", { token, query: { businessId: ctx.businessId, warehouse: ctx.warehouseId, ...query } });
const write = (ctx, command, operationId = randomUUID(), token = ctx.session.token) => call("warehouse", { token,
  body: { businessId: ctx.businessId, warehouseId: ctx.warehouseId, context: ctx.context, command, operationId } });
const stock = (ctx) => db.inventory.findUniqueOrThrow({ where: { productId_warehouseId: { productId: ctx.productId, warehouseId: ctx.warehouseId } } });
const pick = (ctx, quantity) => ({ change: "pick", orderId: ctx.orderId, lines: [{ lineId: ctx.lineId, quantity }] });
const discard = (ctx, operation, token = ctx.session.token, options = {}) => call("warehouse", { token, body: {
  action: "discard", businessId: ctx.businessId, warehouse: ctx.warehouseId, context: ctx.context, operation, ...options,
} });

async function fixture() {
  const seed = await seedWorkspaceFixtures(db, "native-" + randomUUID());
  const { id: businessId, productId, customerId } = seed.businesses.a;
  const warehouseId = "default:" + businessId;
  const barcode = "00" + randomUUID().slice(0, 8).toUpperCase();
  await db.product.update({ where: { id: productId }, data: { barcode } });
  const member = await db.businessUser.findUniqueOrThrow({ where: { businessId_userId: { businessId, userId: seed.users["employee-a"].id } } });
  await db.warehouseGrant.create({ data: { businessId, warehouseId, memberId: member.id, canView: true, canPack: true } });
  const denied = await db.warehouse.create({ data: { businessId, code: "DENIED", name: "Denied Warehouse" } });
  staffCookie.setSession(seed.users["owner-a"].userId, businessId);
  const order = await confirm({ warehouseId, operationId: randomUUID(), customerId, lines: [{ productId, quantity: 3 }] });
  staffCookie.setSession();
  assert.equal(order.error, null);
  const line = await db.fulfillmentOrderLine.findFirstOrThrow({ where: { orderId: order.id } });
  const ctx = { seed, businessId, warehouseId, productId, barcode, deniedId: denied.id, memberId: member.id, orderId: order.id, lineId: line.id };
  ctx.session = await appSession(ctx);
  const snapshot = await read(ctx);
  assert.equal(snapshot.status, 200);
  ctx.context = snapshot.body.context;
  return ctx;
}

test("local Supabase OTP issues a hashed device session and does not accept website cookies", async (t) => {
  const localAccounts = await seedWorkspaceFixtures(db, "demo-local-auth", await seedAuthIdentities());
  const staff = localAccounts.users["employee-a"];
  const { phone } = staff;
  const fixtures = await seedWorkspaceFixtures(db, "native-otp-" + randomUUID());
  const businessId = fixtures.businesses.a.id;
  const warehouseId = "default:" + businessId;
  const membership = await db.businessUser.create({ data: {
    businessId, userId: staff.id, role: "EMPLOYEE",
  } });
  t.after(() => db.businessUser.delete({ where: { id: membership.id } }));
  await db.warehouseGrant.create({ data: { businessId, warehouseId, memberId: membership.id, canView: true } });
  const send = await call("auth", { body: { step: "send", phone } });
  assert.equal(send.status, 200);
  const body = { step: "verify", phone, ...install("Local OTP Android") };
  assert.equal((await call("auth", { body: { ...body, code: "000000" } })).status, 401);
  const verified = await call("auth", { body: { ...body, code: "123456" } });
  assert.equal(verified.status, 201, verified.body.message);
  const { token, deviceId } = verified.body;
  assert.match(token, /^seed_native_/);
  const row = await db.nativeDevice.findUniqueOrThrow({ where: { id: deviceId } });
  assert.equal(row.tokenHash.length, 64);
  assert.equal(JSON.stringify(row).includes(token), false);
  assert.equal((await call("warehouse", { token, query: { businessId, warehouse: warehouseId } })).status, 200);
  const response = await routes.warehouse.GET(new Request(new URL("warehouse", base), { headers: { Cookie: "sb-session=fake" } }));
  assert.equal(response.status, 401);
  assert.equal((await call("devices", { token, body: { action: "revoke", deviceId } })).status, 200);
});

test("native warehouse enforces scopes and validates input while duplicate picks and shipping record one stock movement", async () => {
  const ctx = await fixture();
  const found = await read(ctx, { code: ctx.barcode });
  assert.equal(found.body.content.rows[0].product.barcode, ctx.barcode);
  assert.equal((await read(ctx, { code: "UNKNOWN" })).body.content.rows.length, 0);
  assert.equal((await read(ctx, { warehouse: ctx.deniedId })).status, 403);
  assert.equal((await read(ctx, { businessId: ctx.seed.businesses.b.id })).status, 403);
  const order = await read(ctx, { tab: "orders", order: ctx.orderId });
  assert.equal(order.body.content.order.lines[0].allocated, 3);
  assert.doesNotMatch(JSON.stringify(order.body), /Fixture Customer/);
  assert.equal((await read(ctx, { tab: "orders", order: randomUUID() })).status, 404);
  const beforeStock = await stock(ctx);
  assert.equal((await write(ctx, pick(ctx, -1))).status, 400);
  assert.equal((await write(ctx, pick(ctx, 99))).status, 422);
  assert.equal(await db.warehousePackage.count({ where: { businessId: ctx.businessId } }), 0);

  const pickId = randomUUID();
  const picks = await Promise.all([write(ctx, pick(ctx, 2), pickId), write(ctx, pick(ctx, 2), pickId)]);
  assert.deepEqual(picks.map((entry) => entry.status), [200, 200]);
  assert.equal(picks.filter((entry) => entry.body.applied).length, 1);
  const packageId = picks[0].body.id;
  assert.equal(packageId, picks[1].body.id);
  assert.equal((await write(ctx, { change: "pack", packageId })).status, 200);
  assert.equal((await stock(ctx)).quantity, beforeStock.quantity);
  const today = new Date().toISOString().slice(0, 10);
  const ship = { change: "ship", packageId, shippedOn: today, carrier: "Native Fixture", tracking: "NATIVE-1" };
  const operation = randomUUID();
  const attempts = await Promise.all([write(ctx, ship, operation), write(ctx, ship, operation)]);
  assert.equal(attempts.filter((entry) => entry.status === 200).length, 2);
  assert.equal(attempts.filter((entry) => entry.body.applied).length, 1);
  assert.equal((await write(ctx, ship)).status, 422);
  assert.deepEqual((await read(ctx, { context: ctx.context, operation })).body, { recorded: true, packageId });
  const deliver = { change: "deliver", packageId, deliveredOn: today, lines: [{ lineId: ctx.lineId, quantity: 2 }] };
  assert.equal((await write(ctx, deliver)).status, 200);
  const parcel = await read(ctx, { tab: "shipments", package: packageId });
  assert.equal(parcel.body.content.parcel.status, "DELIVERED");
  staffCookie.setSession(ctx.seed.users["employee-a"].userId, ctx.businessId);
  try {
    const pwaUrl = new URL("/api/staff/warehouse", base);
    pwaUrl.search = new URLSearchParams({ warehouse: ctx.warehouseId, tab: "shipments", package: packageId }).toString();
    const response = await staffWarehouse.GET(new Request(pwaUrl));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).content.parcel, parcel.body.content.parcel);
  } finally { staffCookie.setSession(); }
  assert.equal((await stock(ctx)).quantity, beforeStock.quantity - 2);
  assert.equal(await db.stockMovement.count({ where: { businessId: ctx.businessId, type: "OUT", reference: packageId } }), 1);
  await db.warehouseGrant.update({ where: { warehouseId_memberId: { warehouseId: ctx.warehouseId, memberId: ctx.memberId } },
    data: { canPack: false, canView: false } });
  assert.equal((await read(ctx, { context: ctx.context, operation })).status, 403);
  assert.equal((await write(ctx, deliver)).status, 403);
});

test("an interrupted write can be resolved after re-enrollment, even when a delayed write races discard", async () => {
  const ctx = await fixture();
  const noStockChange = (await stock(ctx)).quantity;
  const committed = randomUUID();
  const first = await write(ctx, pick(ctx, 1), committed);
  assert.equal(first.status, 200);
  const fresh = await appSession(ctx);
  const query = { operation: committed, context: ctx.context };
  assert.deepEqual((await read(ctx, query, fresh.token)).body, { recorded: true, packageId: first.body.id });
  assert.deepEqual((await discard(ctx, committed, fresh.token)).body, { recorded: true, packageId: first.body.id });

  const owner = await appSession(ctx, "owner-a");
  const ownerContext = (await read(ctx, {}, owner.token)).body.context;
  const ownerScope = { ...ctx, context: ownerContext };
  assert.equal((await discard(ownerScope, committed, owner.token)).status, 409);
  assert.equal((await write(ownerScope, pick(ctx, 1), committed, owner.token)).status, 422);
  assert.equal((await discard(ctx, randomUUID(), fresh.token, { warehouse: ctx.deniedId })).status, 403);

  const delayed = randomUUID();
  const discarded = { recorded: false, packageId: null, discarded: true };
  assert.deepEqual((await discard(ctx, delayed, fresh.token)).body, discarded);
  assert.deepEqual((await discard(ctx, delayed, fresh.token)).body, discarded);
  assert.deepEqual((await read(ctx, { operation: delayed, context: ctx.context }, fresh.token)).body, discarded);
  assert.equal((await write(ctx, pick(ctx, 1), delayed, fresh.token)).status, 422);

  const race = randomUUID();
  const [saved, closed] = await Promise.all([write(ctx, pick(ctx, 1), race, fresh.token), discard(ctx, race, fresh.token)]);
  assert.equal(closed.status, 200);
  if (saved.status === 200) assert.deepEqual(closed.body, { recorded: true, packageId: saved.body.id });
  else { assert.equal(saved.status, 422); assert.deepEqual(closed.body, discarded); }
  assert.equal(await db.warehousePackage.count({ where: { businessId: ctx.businessId } }), saved.status === 200 ? 2 : 1);
  assert.equal((await stock(ctx)).quantity, noStockChange);
});

test("expired and revoked devices lose reads and writes, sign-in rotates tokens, and another account cannot revoke a device", async () => {
  const ctx = await fixture();
  const installation = install("Shared station");
  const original = await appSession(ctx, "employee-a", installation);
  const fresh = await appSession(ctx, "employee-a", installation);
  assert.equal((await read(ctx, {}, original.token)).status, 401);
  assert.equal((await read(ctx, {}, fresh.token)).status, 200);
  await db.nativeDevice.update({ where: { id: original.deviceId }, data: {
    createdAt: new Date(Date.now() - 172800000), expiresAt: new Date(Date.now() - 3600000),
  } });
  const expires = await appSession(ctx, "employee-a", install("Expired station"));
  await db.nativeDevice.update({ where: { id: expires.deviceId }, data: {
    createdAt: new Date(Date.now() - 172800000), expiresAt: new Date(Date.now() - 3600000),
  } });
  assert.equal((await read(ctx, {}, expires.token)).status, 401);
  assert.equal((await write(ctx, pick(ctx, 1), randomUUID(), expires.token)).status, 401);
  const stranger = await appSession(ctx, "owner-b");
  const command = { action: "revoke", deviceId: ctx.session.deviceId };
  assert.equal((await call("devices", { token: stranger.token, body: command })).status, 404);
  const list = await call("devices", { token: fresh.token });
  assert.equal(list.body.devices.some((entry) => entry.id === ctx.session.deviceId), true);
  assert.equal(list.body.devices.some((entry) => entry.id === stranger.deviceId), false);
  assert.equal((await call("devices", { token: fresh.token, body: command })).status, 200);
  assert.equal((await call("devices", { token: fresh.token, body: command })).status, 200);
  assert.equal((await read(ctx)).status, 401);
  assert.equal((await write(ctx, pick(ctx, 1))).status, 401);
  assert.equal(await db.warehousePackage.count({ where: { businessId: ctx.businessId } }), 0);
});

test("sandbox push queues a single private-preview-free notification, collects its receipt and skips revoked devices", async () => {
  const previous = [process.env.SEED_NATIVE_PUSH_PROJECT_ID, process.env.SEED_NATIVE_PUSH_ACCESS_TOKEN];
  const projectId = randomUUID();
  process.env.SEED_NATIVE_PUSH_PROJECT_ID = projectId;
  process.env.SEED_NATIVE_PUSH_ACCESS_TOKEN = "local-fixture-only";
  try {
    const ctx = await fixture();
    const token = ctx.session.token;
    const pushToken = "ExpoPushToken[" + randomUUID() + "]";
    const registration = { action: "enable-push", projectId, businessId: ctx.businessId, warehouseId: ctx.warehouseId, token: pushToken };
    assert.equal((await call("devices", { token, body: { ...registration, warehouseId: ctx.deniedId } })).status, 403);
    assert.equal((await call("devices", { token, body: { ...registration, projectId: randomUUID() } })).status, 503);
    assert.equal((await call("devices", { token, body: registration })).status, 200);
    assert.equal((await call("devices", { token, body: registration })).status, 200);
    const { id: queueId } = await db.nativePushSubscription.findFirstOrThrow({ where: { deviceId: ctx.session.deviceId, revokedAt: null } });
    const ticket = randomUUID();
    const calls = [];
    const handlers = createNativePushHandlers(async (url, init) => {
      const payload = JSON.parse(init.body);
      calls.push(payload);
      assert.match(url, /^https:\/\/exp.host\/--\/api\/v2\/push\//);
      const data = url.endsWith("/send") ? { status: "ok", id: ticket } : { [ticket]: { status: "ok" } };
      return Response.json({ data });
    });
    const event = (operationKey) => db.$transaction((tx) => appendIntegrationEvent(tx, {
      businessId: ctx.businessId, warehouseId: ctx.warehouseId, type: "package.shipped",
      operationId: operationKey, entityId: ctx.orderId, orderId: ctx.orderId,
    }));
    const key = "native-test:" + randomUUID();
    await event(key);
    await assert.rejects(event(key), { code: "P2002" });
    assert.equal(await db.integrationJob.count({ where: { queueId } }), 1);
    assert.equal(await runNextIntegrationJob(db, handlers, ctx.businessId), true);
    assert.deepEqual(calls, [{ to: pushToken, title: "SEED Warehouse",
      body: "Warehouse activity is available. Open SEED to review.", channelId: "warehouse" }]);
    await db.integrationJob.updateMany({ where: { queueId, kind: "NATIVE_PUSH_RECEIPT" }, data: { nextRunAt: new Date(0) } });
    assert.equal(await runNextIntegrationJob(db, handlers, ctx.businessId), true);
    assert.deepEqual(calls[1], { ids: [ticket] });
    await db.warehouseGrant.update({ where: { warehouseId_memberId: { warehouseId: ctx.warehouseId, memberId: ctx.memberId } },
      data: { canView: false, canPack: false } });
    const notificationState = (await call("devices", { token })).body.notifications;
    assert.deepEqual(notificationState, { available: true, enabled: false, registered: true });
    await event("native-test:" + randomUUID());
    assert.equal(await runNextIntegrationJob(db, handlers, ctx.businessId), true);
    assert.equal(calls.length, 2);
    assert.equal((await call("devices", { token, body: { action: "disable-push" } })).status, 200);
    assert.equal((await call("devices", { token })).body.notifications.registered, false);
    await db.warehouseGrant.update({ where: { warehouseId_memberId: { warehouseId: ctx.warehouseId, memberId: ctx.memberId } },
      data: { canView: true, canPack: true } });
    assert.equal((await call("devices", { token, body: registration })).status, 200);
    await event("native-test:" + randomUUID());
    assert.equal((await call("devices", { token, body: { action: "revoke", deviceId: ctx.session.deviceId } })).status, 200);
    assert.equal(await runNextIntegrationJob(db, handlers, ctx.businessId), true);
    assert.equal(calls.length, 2);
  } finally {
    ["SEED_NATIVE_PUSH_PROJECT_ID", "SEED_NATIVE_PUSH_ACCESS_TOKEN"].forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
});

