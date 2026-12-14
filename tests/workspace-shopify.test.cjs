const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { test, before, after } = require("node:test");
const { openWorkspaceDatabase } = require("../scripts/workspace-services.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const { ids, pageInfo, order, remoteFulfillment } = require("./fixtures/shopify-2026-10.cjs");
const session = require("./action-context.cjs");

const nativeFetch = global.fetch;
const shop = "seed-contract.myshopify.com";
const secrets = ["fixture-client", "fixture-secret", "fixture-token"];
const names = ["SEED_SHOPIFY_CLIENT_ID", "SEED_SHOPIFY_CLIENT_SECRET", "SEED_SHOPIFY_SHOPS"];
const previous = names.map((name) => process.env[name]);
let db, appDb, hooks, connectionActions, actions, channelActions, registry, queue, handlers, normalize, stockOperation, packing, scopes, versions;
let fixture, businessId, warehouseId, productId, mock;
const testQueues = [];

before(async () => {
  db = await openWorkspaceDatabase();
  const context = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({ "@/supabase/server": context, "next/headers": context, "next/cache": context,
    "./business-access": path.join(__dirname, "../lib/business-access.ts") });
  appDb = require("../prisma/client.ts").default;
  connectionActions = require("../actions/connections.ts");
  actions = require("../actions/shopify.ts");
  channelActions = require("../actions/channels.ts");
  registry = require("../lib/connections/registry.ts");
  packing = require("../actions/packing.ts");
  normalize = require("../lib/shopify/orders.ts").normalizeShopifyOrder;
  queue = require("../lib/integration-worker.ts");
  handlers = require("../lib/channels/publications.ts").channelPublicationHandlers;
  stockOperation = require("../lib/stock-operation.ts").applyPhysicalStockOperation;
  ({ SHOPIFY_SCOPES: scopes, SHOPIFY_VERSION: versions } = require("../lib/shopify/client.ts"));
});

after(async () => {
  if (db && testQueues.length) await db.integrationQueue.updateMany({ where: { id: { in: testQueues } }, data: { paused: true } });
  global.fetch = nativeFetch;
  names.forEach((name, index) => {
    if (previous[index] === undefined) delete process.env[name];
    else process.env[name] = previous[index];
  });
  await Promise.all([db?.$disconnect(), appDb?.$disconnect()]);
  hooks?.deregister();
});

function graph(data, status = 200) {
  return Response.json(data, { status, headers: { "x-shopify-api-version": versions } });
}
async function setup() {
  fixture = await seedWorkspaceFixtures(db, "shopify-" + randomUUID());
  businessId = fixture.businesses.a.id;
  warehouseId = "default:" + businessId;
  productId = fixture.businesses.a.productId;
  session.setSession(fixture.users["owner-a"].userId, businessId);
  process.env.SEED_SHOPIFY_CLIENT_ID = secrets[0];
  process.env.SEED_SHOPIFY_CLIENT_SECRET = secrets[1];
  process.env.SEED_SHOPIFY_SHOPS = JSON.stringify({ [businessId]: [shop] });
  mock = { tokens: 0, calls: [], dev: true, refuseToken: false, order: order(), orderIds: [], remoteStock: 0,
    fulfillments: [], lostFulfillmentResponse: false, throttle: false, stockAvailable: 0 };
  global.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, shop);
    assert.equal(init.redirect, "error");
    assert.equal(url.search, "");
    if (url.pathname === "/admin/oauth/access_token") {
      const params = new URLSearchParams(init.body);
      assert.equal(params.get("grant_type"), "client_credentials");
      assert.equal(params.get("client_id"), secrets[0]);
      assert.equal(params.get("client_secret"), secrets[1]);
      mock.tokens++;
      return mock.refuseToken ? graph({}, 401) : Response.json({ access_token: secrets[2], scope: scopes.join(","), expires_in: 86399 });
    }
    assert.equal(url.pathname, "/admin/api/2026-10/graphql.json");
    assert.equal(init.headers["X-Shopify-Access-Token"], secrets[2]);
    const { query, variables } = JSON.parse(init.body);
    mock.calls.push({ query, variables });
    if (query.includes("SeedShop")) return graph({ data: {
      shop: { id: ids.shop, myshopifyDomain: shop, name: "SEED test shop", plan: { partnerDevelopment: mock.dev } },
      currentAppInstallation: { accessScopes: (mock.scopes ?? scopes).map((handle) => ({ handle })) },
    } });
    if (query.includes("SeedCatalog")) {
      return graph({ data: variables.variants ? { productVariants: { nodes: [
        { id: ids.variant, sku: "DEV-ITEM", displayName: "Fixture Item", inventoryItem: { id: ids.inventory, tracked: true } },
      ], pageInfo: variables.variantsAfter ? pageInfo : { hasNextPage: true, endCursor: "catalog-next" } } } :
        { locations: { nodes: [{ id: ids.location, name: "Dev warehouse", isActive: true }], pageInfo } } });
    }
    if (query.includes("SeedOrderPage")) {
      assert.match(variables.query, /updated_at:>=/);
      if (mock.throttle) { mock.throttle = false; return new Response(null, { status: 429, headers: { "retry-after": "7" } }); }
      const index = variables.after ? Number(variables.after) : 0;
      const node = mock.orderIds[index];
      return graph({ data: { orders: {
        edges: node ? [{ cursor: String(index + 1), node: { id: node, updatedAt: mock.order.updatedAt } }] : [],
        pageInfo: { hasNextPage: index + 1 < mock.orderIds.length, endCursor: node ? String(index + 1) : null },
      } } });
    }
    if (query.includes("SeedOrder")) return graph({ data: { order: { ...mock.order, id: variables.id } } });
    if (query.includes("SeedInventory")) return graph({ data: { productVariant: { inventoryItem: {
      id: ids.inventory, tracked: true, inventoryLevel: { quantities: [{ name: "available", quantity: mock.stockAvailable }] },
    } } } });
    if (query.includes("SeedStock")) {
      assert.match(query, /@idempotent/);
      const input = variables.input.quantities[0];
      assert.equal(input.changeFromQuantity, mock.stockAvailable);
      assert.equal(input.locationId, ids.location);
      mock.stockAvailable = input.quantity;
      mock.remoteStock++;
      return graph({ data: { inventorySetQuantities: { inventoryAdjustmentGroup: {
        changes: [{ name: "available", quantityAfterChange: mock.stockAvailable }],
      }, userErrors: [] } } });
    }
    if (query.includes("SeedShipment")) return graph({ data: { order: {
      fulfillments: mock.fulfillments, fulfillmentsCount: { count: mock.fulfillments.length, precision: "EXACT" },
      fulfillmentOrders: { pageInfo, nodes: [{ id: ids.fulfillmentOrder, status: "OPEN",
        assignedLocation: { location: { id: ids.location } }, lineItems: { pageInfo, nodes: [{
          id: ids.fulfillmentLine, remainingQuantity: mock.fulfillments.length ? 0 : 3, lineItem: { id: ids.line },
        }] },
      }] },
    } } });
    if (query.includes("SeedFulfillmentProof")) return graph({ data: { node: mock.fulfillments[0] ?? null } });
    if (query.includes("SeedFulfill")) {
      const groups = variables.fulfillment.lineItemsByFulfillmentOrder;
      assert.deepEqual(groups, [{ fulfillmentOrderId: ids.fulfillmentOrder, fulfillmentOrderLineItems: [{ id: ids.fulfillmentLine, quantity: 3 }] }]);
      assert.equal(variables.fulfillment.notifyCustomer, false);
      mock.fulfillments.push(remoteFulfillment(variables.fulfillment.trackingInfo.number, variables.fulfillment.trackingInfo.company));
      if (mock.lostFulfillmentResponse) throw new Error("Synthetic lost response");
      return graph({ data: { fulfillmentCreate: { fulfillment: { id: ids.fulfillment, status: "SUCCESS" }, userErrors: [] } } });
    }
    if (query.includes("SeedTracking")) {
      mock.fulfillments[0].trackingInfo = [variables.tracking];
      return graph({ data: { fulfillmentTrackingInfoUpdate: { fulfillment: { id: ids.fulfillment, status: "SUCCESS" }, userErrors: [] } } });
    }
    throw new Error("Unexpected Shopify request operation");
  };
}

function ok(value) {
  assert.equal(value.error, null);
  return value.data;
}

async function makeChannel() {
  const connected = ok(await connectionActions.connectShopifyAction({ shop }));
  const { id } = ok(await actions.createShopifyChannelAction({ businessId, connectionId: connected.id,
    requestId: randomUUID(), key: "shopify-contract", name: "Shopify dev", customerId: fixture.businesses.a.customerId,
  }));
  testQueues.push(id);
  return { businessId, channelId: id, connectionId: connected.id };
}
async function map(scope) {
  ok(await channelActions.saveChannelMappingAction({ ...scope, type: "LOCATION", externalLocationId: ids.location, warehouseId, buffer: 1, quota: null }));
  ok(await channelActions.saveChannelMappingAction({ ...scope, type: "SKU", externalSku: ids.variant, productId }));
}
async function resume(scope) { ok(await channelActions.setChannelPausedAction({ ...scope, paused: false })); }
const sale = (scope, externalOrderId = ids.order) => db.channelOrder.findUniqueOrThrow({
  where: { channelId_externalOrderId: { channelId: scope.channelId, externalOrderId } },
  include: { sale: { include: { items: true, transactions: true } }, order: { include: { lines: true } } },
});
async function runJobs() {
  for (let attempt = 0; attempt < 12; attempt++) {
    if (!await queue.runNextIntegrationJob(appDb, handlers, businessId)) return;
  }
  throw new Error("Fixture channel jobs did not drain");
}

test("only the authorized same-organization development store is accepted and the token is encrypted and renewed", async () => {
  await setup();
  assert.ok((await connectionActions.connectShopifyAction({ shop: "evil.example.com" })).error);
  assert.equal(mock.tokens, 0);
  mock.dev = false;
  assert.equal((await connectionActions.connectShopifyAction({ shop })).code, "SHOPIFY_DEV_STORE");
  mock.dev = true;
  mock.scopes = ["read_orders"];
  assert.equal((await connectionActions.connectShopifyAction({ shop })).code, "SCOPE_MISMATCH");
  mock.scopes = null;
  const { id } = ok(await connectionActions.connectShopifyAction({ shop }));
  const summary = ok(await connectionActions.getConnectionsAction());
  assert.ok(!JSON.stringify(summary).includes(secrets[2]));
  const stored = await db.integrationConnection.findUniqueOrThrow({ where: { id }, include: { credential: true } });
  assert.equal(stored.externalAccountId, ids.shop);
  assert.ok(!JSON.stringify(stored.credential.sealed).includes(secrets[2]));
  const reference = await registry.captureConnectionWork({ businessId, connectionId: id, capability: "shopify:orders" });
  const before = mock.tokens;
  await db.integrationConnection.update({ where: { id }, data: { expiresAt: new Date(1) } });
  await registry.runConnectionWork(reference, async () => null);
  assert.equal(mock.tokens, before + 1);
  assert.ok((await db.integrationConnection.findUniqueOrThrow({ where: { id } })).expiresAt > new Date());
  mock.refuseToken = true;
  await db.integrationConnection.update({ where: { id }, data: { expiresAt: new Date(1) } });
  assert.equal((await connectionActions.testConnectionAction(id)).code, "INVALID_CREDENTIAL");
  assert.equal((await db.integrationConnection.findUniqueOrThrow({ where: { id } })).status, "AUTH_REQUIRED");
  mock.refuseToken = false;
  assert.equal(ok(await connectionActions.connectShopifyAction({ shop, connectionId: id })).id, id);

  session.setSession(fixture.users["owner-b"].userId, fixture.businesses.b.id);
  assert.equal((await connectionActions.connectShopifyAction({ shop })).code, "ACCESS_DENIED");
  assert.equal((await connectionActions.testConnectionAction(id)).code, "NOT_FOUND");
});

test("Shopify catalog, preview, durable pages and replay preserve exact source money and resolve mappings", async () => {
  await setup();
  const scope = await makeChannel();
  const catalog = ok(await actions.getShopifyCatalogAction({ ...scope, tab: "variants", sku: "DEV-ITEM" }));
  assert.equal(catalog.productVariants.nodes[0].id, ids.variant);
  assert.equal(catalog.productVariants.pageInfo.endCursor, "catalog-next");
  const next = ok(await actions.getShopifyCatalogAction({ ...scope, tab: "variants", cursor: "catalog-next" }));
  assert.equal(next.productVariants.pageInfo.hasNextPage, false);
  assert.equal(ok(await actions.getShopifyCatalogAction({ ...scope, tab: "locations" })).locations.nodes[0].id, ids.location);
  await resume(scope);
  const secondId = "gid://shopify/Order/501";
  mock.orderIds = [ids.order, secondId];
  mock.throttle = true;
  assert.equal(ok(await actions.shopifyPollAction({ ...scope, rescan: false })).pollError, "RATE_LIMITED");
  const state = () => db.shopifySync.findUniqueOrThrow({ where: { channelId: scope.channelId } });
  assert.ok((await state()).nextPollAt.getTime() > Date.now() + 5000);
  await db.shopifySync.update({ where: { channelId: scope.channelId }, data: { nextPollAt: new Date(1) } });
  await actions.shopifyPollAction({ ...scope, rescan: false });
  assert.equal((await state()).cursor, "1");
  const missing = await db.channelInbox.findFirstOrThrow({ where: { channelId: scope.channelId, externalOrderId: ids.order } });
  assert.equal(missing.code, "LOCATION");
  await map(scope);
  const preview = ok(await actions.fetchShopifyOrderAction({ ...scope, externalId: "500", apply: false }));
  assert.equal(preview.preview.total, "76.89");
  assert.equal(preview.payment, "PAID");
  assert.equal(ok(await channelActions.changeChannelInboxAction({ ...scope, id: missing.id, action: "RETRY" })).status, "APPLIED");
  await actions.shopifyPollAction({ ...scope, rescan: false });
  assert.equal((await state()).cursor, null);
  assert.ok((await state()).watermark);
  assert.equal(await db.channelOrder.count({ where: { channelId: scope.channelId } }), 2);
  const original = await sale(scope);
  assert.equal(original.sale.totalAmount.toFixed(2), "76.89");
  assert.equal(original.sale.discountAmount.toFixed(2), "5.01");
  assert.equal(original.sale.taxAmount.toFixed(2), "4.37");
  assert.equal(original.sale.shippingAmount.toFixed(2), "8.50");
  assert.equal(original.sale.paidAmount.toFixed(2), "0.00");
  const replays = await Promise.all([1, 2].map(() => actions.fetchShopifyOrderAction({ ...scope, externalId: ids.order, apply: true })));
  for (const replay of replays) assert.equal(ok(replay).inbox.id, missing.id);
  assert.equal((await sale(scope)).sale.transactions.length, 1);
  const later = new Date(new Date(mock.order.updatedAt).getTime() + 1000).toISOString();
  mock.order = order({ quantity: 2, discount: "3.03", tax: "2.05", shipping: "6.00", total: "51.04", updatedAt: later, createdAt: mock.order.createdAt });
  assert.equal(ok(await actions.fetchShopifyOrderAction({ ...scope, externalId: ids.order, apply: true })).inbox.status, "APPLIED");
  const updated = await sale(scope);
  assert.equal(updated.saleId, original.saleId);
  assert.equal(updated.sale.totalAmount.toFixed(2), "51.04");
  assert.equal(updated.order.lines[0].allocated, 2);
  mock.order = order({ updatedAt: new Date(new Date(later).getTime() - 500).toISOString() });
  assert.equal(ok(await actions.fetchShopifyOrderAction({ ...scope, externalId: "500", apply: true })).inbox.code, "STALE");
  mock.order = { ...mock.order, updatedAt: new Date(new Date(later).getTime() + 1000).toISOString(), cancelledAt: later };
  assert.equal(ok(await actions.fetchShopifyOrderAction({ ...scope, externalId: "500", apply: true })).inbox.status, "APPLIED");
  const cancelled = await sale(scope);
  assert.equal(cancelled.sale.totalAmount.toFixed(2), "0.00");
  assert.equal(cancelled.order.lines[0].allocated, 0);
  assert.equal(cancelled.order.lines[0].fulfilled, 0);
  assert.equal((await db.inventory.findUniqueOrThrow({ where: { productId_warehouseId: { productId, warehouseId } } })).quantity, 10);
  assert.equal(normalize(order({ taxesIncluded: true }), false).event.providerIssue.code, "SHOPIFY_TAX_INCLUDED");
  assert.equal(normalize(order({ displayFulfillmentStatus: "FULFILLED" }), false).event.providerIssue.code, "SHOPIFY_ALREADY_FULFILLED");
});

test("stock compares and sets available with an idempotency key and a held Shopify inbox blocks publishing", async () => {
  await setup();
  const scope = await makeChannel();
  await resume(scope);
  await map(scope);
  await actions.shopifyPollAction({ ...scope, rescan: false });
  ok(await actions.fetchShopifyOrderAction({ ...scope, externalId: "500", apply: true }));
  ok(await actions.setShopifyWritesAction({ ...scope, inventoryOn: true, shipmentsOn: false }));
  await runJobs();
  assert.equal(mock.stockAvailable, 4);
  await db.$transaction((tx) => stockOperation(tx, { businessId, warehouseId, productId,
    actorId: fixture.users["owner-a"].id, operationId: randomUUID(), reference: "Shopify contract receipt", quantityDelta: 4 }));
  ok(await channelActions.reconcileChannelAction(scope));
  await runJobs();
  assert.equal(mock.stockAvailable, 8);
  assert.equal(mock.remoteStock, 2);
  ok(await channelActions.reconcileChannelAction(scope));
  await runJobs();
  assert.equal(mock.remoteStock, 2);
  const mutation = mock.calls.find((call) => call.query.includes("SeedStock"));
  assert.equal(mutation.variables.key.length, 64);
  mock.order = order({ id: "gid://shopify/Order/999", taxesIncluded: true });
  const result = ok(await actions.fetchShopifyOrderAction({ ...scope, externalId: "999", apply: true }));
  assert.equal(result.inbox.status, "EXCEPTION");
  ok(await channelActions.reconcileChannelAction(scope));
  await runJobs();
  assert.equal(await db.integrationJob.count({ where: { queueId: scope.channelId, resultCode: "SHOPIFY_INBOX_BEHIND" } }), 1);
  assert.equal(mock.remoteStock, 2);
});

test("a package exports fulfillment exactly once, recovers a lost response and updates tracking", async () => {
  await setup();
  const scope = await makeChannel();
  await map(scope);
  await resume(scope);
  ok(await actions.setShopifyWritesAction({ ...scope, inventoryOn: false, shipmentsOn: true }));
  ok(await actions.fetchShopifyOrderAction({ ...scope, externalId: "500", apply: true }));
  const linked = await sale(scope);
  const created = await packing.createWarehousePackageAction({
    warehouseId, orderId: linked.orderId, operationId: randomUUID(), lines: [{ lineId: linked.order.lines[0].id, quantity: 3 }],
  });
  assert.equal(created.error, null);
  assert.equal((await packing.updateWarehousePackageAction({ warehouseId, packageId: created.id, operationId: randomUUID(), change: "pack" })).error, null);
  assert.equal((await packing.updateWarehousePackageAction({ warehouseId, packageId: created.id, operationId: randomUUID(),
    change: "ship", carrier: "Fixture Carrier", tracking: "DEV-TRACK", shippedOn: "2026-12-04" })).error, null);
  mock.lostFulfillmentResponse = true;
  await runJobs();
  assert.equal(mock.fulfillments.length, 1);
  const marker = () => db.shopifyShipment.findUniqueOrThrow({ where: { channelId_packageId: { channelId: scope.channelId, packageId: created.id } } });
  assert.equal((await marker()).state, "SUBMITTING");
  await db.integrationJob.updateMany({ where: { queueId: scope.channelId, kind: "CHANNEL_SHIPMENT" }, data: { nextRunAt: new Date(1) } });
  await runJobs();
  assert.equal((await marker()).fulfillmentId, ids.fulfillment);
  assert.equal(mock.fulfillments.length, 1);
  assert.equal(mock.calls.filter((call) => call.query.includes("mutation SeedFulfill")).length, 1);

  assert.equal((await packing.updateWarehousePackageAction({ warehouseId, packageId: created.id, operationId: randomUUID(),
    change: "issue", reason: "Fixture corrected tracking", correction: { carrier: "Fixture Carrier", tracking: "DEV-UPDATED" } })).error, null);
  await runJobs();
  assert.equal(mock.fulfillments[0].trackingInfo[0].number, "DEV-UPDATED");
  const middle = new Date(new Date(mock.order.updatedAt).getTime() + 600).toISOString();
  mock.order = { ...mock.order, displayFulfillmentStatus: "FULFILLED", updatedAt: new Date(new Date(mock.order.updatedAt).getTime() + 1200).toISOString() };
  assert.equal(ok(await actions.fetchShopifyOrderAction({ ...scope, externalId: "500", apply: true })).inbox.code, "UNCHANGED");
  mock.order = order({ updatedAt: middle, createdAt: mock.order.createdAt, quantity: 2, discount: "3.03", tax: "2.05", shipping: "6.00", total: "51.04" });
  assert.equal(ok(await actions.fetchShopifyOrderAction({ ...scope, externalId: "500", apply: true })).inbox.code, "STALE");
  assert.equal((await sale(scope)).order.lines[0].fulfilled, 3);
  const other = fixture.businesses.b.id;
  session.setSession(fixture.users["owner-b"].userId, other);
  assert.match((await actions.fetchShopifyOrderAction({ businessId: other, channelId: scope.channelId, externalId: "500", apply: true })).error, /access denied/);
});
