/* eslint-disable @typescript-eslint/no-require-imports -- Load the existing server actions with the isolated verified session fixture. */
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { before, after, test } = require("node:test");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { openWorkspaceDatabase } = require("../scripts/workspace-services.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const auth = require("./action-context.cjs");
let db, hooks, appDb, api, workflow;
const origin = "http://127.0.0.1:3000";
const endpoint = origin + "/api/staff/warehouse";

before(async () => {
  db = await openWorkspaceDatabase();
  const mock = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({ "@/supabase/server": mock, "next/headers": mock, "next/cache": mock });
  appDb = require("../prisma/client.ts").default;
  api = require("../app/api/staff/warehouse/route.ts");
  workflow = require("../actions/order-workflow.ts");
});
after(async () => {
  await Promise.all([db?.$disconnect(), appDb?.$disconnect()]);
  hooks?.deregister();
});

async function fixture() {
  const seed = await seedWorkspaceFixtures(db, "staff-mobile-" + randomUUID());
  const { id: businessId, productId } = seed.businesses.a;
  const warehouseId = "default:" + businessId;
  const barcode = "000" + randomUUID().slice(0, 8);
  await db.product.update({ where: { id: productId }, data: { barcode } });
  const member = await db.businessUser.findUniqueOrThrow({ where: { businessId_userId: { businessId, userId: seed.users["employee-a"].id } } });
  await db.warehouseGrant.create({ data: { businessId, warehouseId, memberId: member.id, canView: true, canPack: true } });
  const denied = await db.warehouse.create({ data: { businessId, code: "DENIED", name: "Denied Warehouse" } });
  const ctx = { seed, businessId, warehouseId, productId, barcode, memberId: member.id, denied: denied.id };
  signIn(ctx, "owner-a");
  const confirmed = await workflow.confirmFulfillmentOrderAction({ warehouseId, operationId: randomUUID(),
    customerId: seed.businesses.a.customerId, lines: [{ productId, quantity: 3 }] });
  assert.equal(confirmed.error, null);
  ctx.orderId = confirmed.id;
  ctx.lineId = (await db.fulfillmentOrderLine.findFirstOrThrow({ where: { orderId: ctx.orderId } })).id;
  signIn(ctx, "employee-a");
  const inventory = await get({ warehouse: warehouseId });
  ctx.context = inventory.body.context;
  return ctx;
}

function signIn(ctx, staff) { auth.setSession(ctx.seed.users[staff].userId, ctx.businessId); }
async function get(query) {
  const response = await api.GET(new Request(endpoint + "?" + new URLSearchParams(query)));
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  return { status: response.status, body: await response.json() };
}
async function post(ctx, command, operationId = randomUUID(), headers = { "Content-Type": "application/json", Origin: origin }) {
  const response = await api.POST(new Request(endpoint, { method: "POST", headers, body: JSON.stringify({
    context: ctx.context, warehouseId: ctx.warehouseId, operationId, command,
  }) }));
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  return { status: response.status, body: await response.json() };
}
const check = (ctx, operation) => get({ warehouse: ctx.warehouseId, context: ctx.context, operation });
const stock = (ctx) => db.inventory.findUniqueOrThrow({ where: { productId_warehouseId: { productId: ctx.productId, warehouseId: ctx.warehouseId } } });

test("mobile reads exact leading-zero barcodes, scoped order details, and reject altered warehouse and order identifiers", async () => {
  const ctx = await fixture();
  const found = await get({ warehouse: ctx.warehouseId, code: ctx.barcode });
  assert.equal(found.status, 200);
  assert.equal(found.body.content.rows.length, 1);
  assert.equal(found.body.content.rows[0].product.barcode, ctx.barcode);
  assert.equal((await get({ warehouse: ctx.warehouseId, code: "no-match" })).body.content.rows.length, 0);
  assert.equal((await get({ warehouse: ctx.warehouseId, q: "fixture item" })).body.content.rows.length, 1);
  assert.equal(found.body.warehouses.length, 1);
  assert.equal((await get({ warehouse: ctx.denied })).status, 403);
  assert.equal((await get({ warehouse: "default:" + ctx.seed.businesses.b.id })).status, 403);
  const order = await get({ tab: "orders", warehouse: ctx.warehouseId, order: ctx.orderId });
  assert.equal(order.status, 200);
  assert.equal(order.body.content.order.lines[0].allocated, 3);
  assert.equal(JSON.stringify(order.body).includes("Fixture Customer"), false);
  assert.equal((await get({ tab: "orders", warehouse: ctx.warehouseId, order: "arbitrary" })).status, 404);
  assert.equal((await get({ tab: "orders", warehouse: ctx.warehouseId, number: "abc" })).status, 400);
  auth.setSession();
  assert.equal((await get({ warehouse: ctx.warehouseId })).status, 401);
});

test("picked draft, packing, dispatch and delivery are atomic and replay stable identifiers", async () => {
  const ctx = await fixture();
  const before = await stock(ctx);
  const pick = { change: "pick", orderId: ctx.orderId, lines: [{ lineId: ctx.lineId, quantity: 2 }] };
  const pickId = randomUUID();
  const [first, duplicate] = await Promise.all([post(ctx, pick, pickId), post(ctx, pick, pickId)]);
  assert.equal(first.status, 200);
  assert.equal(duplicate.status, 200);
  assert.equal(first.body.id, duplicate.body.id);
  assert.equal([first.body.applied, duplicate.body.applied].filter(Boolean).length, 1);
  const packageId = first.body.id;
  assert.equal((await stock(ctx)).quantity, before.quantity);
  assert.deepEqual((await check(ctx, pickId)).body, { recorded: true, packageId });
  assert.equal((await post(ctx, { change: "pack", packageId })).status, 200);
  assert.equal((await stock(ctx)).quantity, before.quantity);

  const shippedOn = new Date().toISOString().slice(0, 10);
  const ship = { change: "ship", packageId, shippedOn, carrier: "Fixture Carrier", tracking: "TEST-SHIP" };
  const operationId = randomUUID();
  const receipts = await Promise.all([post(ctx, ship, operationId), post(ctx, ship, operationId), post(ctx, ship, randomUUID())]);
  assert.equal(receipts.filter((item) => item.status === 200).length, 2);
  assert.equal(receipts.filter((item) => item.body.applied).length, 1);
  assert.equal((await stock(ctx)).quantity, before.quantity - 2);
  assert.equal((await stock(ctx)).reservedQty, before.reservedQty - 2);
  assert.equal(await db.stockMovement.count({ where: { businessId: ctx.businessId, reference: packageId, type: "OUT" } }), 1);
  assert.equal((await check(ctx, operationId)).body.recorded, true);

  const delivery = { change: "deliver", packageId, deliveredOn: shippedOn, lines: [{ lineId: ctx.lineId, quantity: 1 }] };
  const deliveryId = randomUUID();
  const delivered = await post(ctx, delivery, deliveryId);
  assert.equal(delivered.status, 200);
  assert.equal((await post(ctx, delivery, deliveryId)).body.applied, false);
  assert.equal((await db.warehousePackageItem.findFirstOrThrow({ where: { packageId } })).delivered, 1);
  assert.equal((await post(ctx, delivery)).status, 200);
  const read = await get({ tab: "shipments", warehouse: ctx.warehouseId, package: packageId });
  assert.equal(read.body.content.parcel.status, "DELIVERED");
  assert.equal((await get({ tab: "shipments", warehouse: ctx.warehouseId, tracking: "TEST-SHIP" })).body.content.rows[0].id, packageId);
  assert.equal((await stock(ctx)).quantity, before.quantity - 2);
});

test("invalid values, foreign origin, account changes and revoked grants cannot create or replay a package", async () => {
  const ctx = await fixture();
  const change = { change: "pick", orderId: ctx.orderId, lines: [{ lineId: ctx.lineId, quantity: 2 }] };
  const before = await stock(ctx);
  assert.equal((await post(ctx, { ...change, lines: [{ lineId: ctx.lineId, quantity: -1 }] })).status, 400);
  assert.equal((await post(ctx, { ...change, lines: [{ lineId: ctx.lineId, quantity: 20 }] })).status, 422);
  assert.equal((await post(ctx, change, randomUUID(), { "Content-Type": "application/json", Origin: "https://another.example" })).status, 403);
  assert.equal((await api.POST(new Request("http://localhost:3000/api/staff/warehouse", { method: "POST",
    headers: { Host: "127.0.0.1:3000", Origin: origin, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" },
    body: JSON.stringify({ context: ctx.context, warehouseId: ctx.warehouseId, operationId: randomUUID(),
      command: { ...change, lines: [{ lineId: ctx.lineId, quantity: 20 }] } }),
  }))).status, 422);
  assert.equal(await db.warehousePackage.count({ where: { businessId: ctx.businessId } }), 0);
  const operationId = randomUUID();
  assert.equal((await post(ctx, change, operationId)).status, 200);
  signIn(ctx, "owner-a");
  assert.equal((await get({ warehouse: ctx.warehouseId, context: ctx.context })).status, 409);
  assert.equal((await post(ctx, change, operationId)).status, 403);
  assert.equal((await check(ctx, operationId)).status, 403);
  signIn(ctx, "employee-a");
  await db.warehouseGrant.update({ where: { warehouseId_memberId: { warehouseId: ctx.warehouseId, memberId: ctx.memberId } },
    data: { canPack: false } });
  assert.equal((await get({ warehouse: ctx.warehouseId })).body.warehouses[0].canPack, false);
  assert.equal((await post(ctx, change, operationId)).status, 403);
  assert.equal((await check(ctx, operationId)).status, 403);
  await db.warehouseGrant.update({ where: { warehouseId_memberId: { warehouseId: ctx.warehouseId, memberId: ctx.memberId } },
    data: { canView: false } });
  assert.equal((await get({ warehouse: ctx.warehouseId })).status, 403);
  assert.equal((await stock(ctx)).quantity, before.quantity);
});

test("the service worker caches only the public allowlist and serves only a public offline fallback", async () => {
  const listeners = {};
  const stored = new Map();
  const names = ["seed-staff-shell-old", "another-app"];
  const removed = [];
  let offline = false;
  let claimed = false;
  const context = {
    URL, Request: class { constructor(path, options) { this.path = path; this.options = options; } },
    Response, Promise,
    caches: {
      open: async () => ({ addAll: async (requests) => requests.forEach(({ path, options }) => {
        assert.equal(options.credentials, "omit");
        stored.set(path, new Response("public " + path));
      }) }),
      match: async (path) => stored.get(path),
      keys: async () => names,
      delete: async (name) => { removed.push(name); },
    },
    fetch: async () => { if (offline) throw Error("offline"); return new Response("network"); },
    self: {
      location: { origin }, addEventListener: (name, fn) => listeners[name] = fn,
      skipWaiting: async () => {}, clients: { claim: async () => { claimed = true; } },
    },
  };
  vm.runInNewContext(readFileSync(path.join(__dirname, "..", "public", "seed-staff-sw.js"), "utf8"), context);
  const wait = (event) => new Promise((resolve, reject) => listeners[event]({ waitUntil: (task) => task.then(resolve, reject) }));
  await wait("install");
  assert.equal(stored.size, 5);
  assert.ok([...stored.keys()].every((key) => key.startsWith("/pwa/")));
  await wait("activate");
  assert.deepEqual(removed, ["seed-staff-shell-old"]);
  assert.equal(claimed, true);
  const dispatch = (path, method = "GET", mode = "cors") => {
    let result;
    listeners.fetch({ request: { url: origin + path, method, mode }, respondWith: (response) => { result = response; } });
    return result;
  };
  assert.equal(dispatch("/api/staff/warehouse"), undefined);
  assert.equal(dispatch("/staff", "POST"), undefined);
  assert.equal(dispatch("/inventory/packing", "GET", "navigate"), undefined);
  assert.equal(await (await dispatch("/staff", "GET", "navigate")).text(), "network");
  offline = true;
  assert.equal(await (await dispatch("/staff?warehouse=private", "GET", "navigate")).text(), "public /pwa/offline.html");
  assert.equal(dispatch("/pwa/seed-192.png?customer=private"), undefined);
  assert.equal(stored.size, 5);
});

