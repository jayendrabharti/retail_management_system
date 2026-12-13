const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { mkdirSync, mkdtempSync, readdirSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const { before, after, test } = require("node:test");
const { setTimeout: wait } = require("node:timers/promises");
const { openWorkspaceDatabase, verifyWorkspaceAuth } = require("../scripts/workspace-services.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const { createReceiver } = require("../scripts/webhook-receiver.cjs");
const session = require("./action-context.cjs");

const run = promisify(execFile);
const root = path.resolve(__dirname, "..");
const receiverOrigin = "http://127.0.0.1:55440";
const secret = randomBytes(32).toString("base64url");
let db, actionDb, actions, handlers, fixture, hooks, receiver, directory, queue, warehouseId, businessId;
const startWorker = (scope = businessId) => run(
  process.execPath, ["scripts/webhook-worker.cjs", "--once", "--business", scope], { cwd: root, timeout: 20000 },
);
const due = (id) => db.integrationJob.update({ where: { id }, data: { nextRunAt: new Date(Date.now() - 1000) } });
const job = (id) => db.integrationJob.findUniqueOrThrow({ where: { id }, include: { event: true, attempts: { orderBy: { startedAt: "asc" } } } });
const testDelivery = (subscriptionId, delaySeconds = 0, requestId = randomUUID(), business = businessId) =>
  actions.scheduleWebhookTestAction({ businessId: business, subscriptionId, delaySeconds, requestId });

before(async () => {
  db = await openWorkspaceDatabase();
  await verifyWorkspaceAuth();
  assert.equal(process.env.SEED_WEBHOOK_LOCAL_RECEIVER, "1", "Run node scripts/workspace-webhooks.cjs configure first");
  fixture = await seedWorkspaceFixtures(db, "webhook-" + randomUUID());
  businessId = fixture.businesses.a.id;
  warehouseId = "default:" + businessId;
  const setupDir = path.join(root, ".workspace");
  mkdirSync(setupDir, { recursive: true });
  directory = mkdtempSync(path.join(setupDir, "webhook-test-"));
  receiver = createReceiver(secret, directory);
  receiver.listen(55440, "127.0.0.1");
  await once(receiver, "listening");
  const context = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({
    "@/supabase/server": context, "next/headers": context, "next/cache": context,
    "./business-access": path.join(root, "lib", "business-access.ts"),
  });
  actionDb = require("../prisma/client.ts").default;
  actions = require("../actions/webhooks.ts");
  handlers = require("../lib/webhooks/worker.ts").webhookHandlers;
  queue = require("../lib/integration-worker.ts");
});

after(async () => {
  if (receiver?.listening) await new Promise((resolve) => receiver.close(resolve));
  await Promise.all([db?.$disconnect(), actionDb?.$disconnect()]);
  hooks?.deregister();
});

function owner() {
  session.setSession(fixture.users["owner-a"].userId, businessId);
}

async function register(url = "/webhook", overrides = {}) {
  const result = await actions.saveWebhookAction({
    businessId, requestId: randomUUID(), name: "Fixture hook", destination: receiverOrigin + url, warehouseId,
    eventTypes: ["order.confirmed", "package.shipped"], delaySeconds: 0, alert: false, secret, ...overrides,
  });
  assert.equal(result.error, null);
  return result.data.id;
}

test("denies unauthorized administration, validates filters and pins safe DNS answers", async () => {
  const { parseWebhookDestination, resolveWebhookDestination } = require("../lib/webhooks/destination.ts");
  owner();
  const requestId = randomUUID();
  const [id, repeated] = await Promise.all([register("/webhook", { requestId }), register("/webhook", { requestId })]);
  assert.equal(id, repeated);
  const summary = await actions.getWebhooksAction({ businessId });
  assert.equal(summary.data.subscriptions[0].id, id);
  assert.ok(!JSON.stringify(summary).includes(secret));
  assert.ok(!JSON.stringify(summary).includes("sealedSecret"));

  session.setSession(fixture.users["employee-a"].userId, businessId);
  assert.match((await actions.getWebhooksAction({ businessId })).error, /administrator/);
  const other = fixture.businesses.b.id;
  session.setSession(fixture.users["owner-b"].userId, other);
  assert.match((await actions.getWebhookHistoryAction({ businessId: other, subscriptionId: id })).error, /access denied/);
  assert.match((await testDelivery(id, 0, randomUUID(), other)).error, /access denied/);
  assert.match((await actions.setWebhookPausedAction({ businessId: other, subscriptionId: id, paused: true })).error, /access denied/);
  owner();
  const saveInvalid = (extra) => actions.saveWebhookAction({
    businessId, requestId: randomUUID(), name: "Invalid", destination: receiverOrigin + "/webhook", warehouseId,
    eventTypes: ["order.confirmed"], delaySeconds: 0, alert: false, secret, ...extra,
  });
  assert.match((await saveInvalid({ destination: "http://127.0.0.1:55439/webhook" })).error, /public HTTPS/);
  assert.match((await saveInvalid({ warehouseId: "default:" + other })).error, /access denied/);
  assert.match((await saveInvalid({ orderId: "unknown-order" })).error, /filter order/);
  assert.equal((await saveInvalid({ eventTypes: ["unknown.event"] })).data, null);
  assert.equal((await testDelivery(id, -1)).data, null);

  for (const url of ["https://localhost/", "https://127.0.0.1/", "https://[::1]/", "http://169.254.169.254/",
    "https://webhook.seed.test/", "https://receiver.example.org:444/", "https://receiver.example.org/path?a=b",
    "https://user:token@receiver.example.org/", "http://127.0.0.1:55440/other"]) {
    assert.throws(() => parseWebhookDestination(url));
  }
  const url = "https://receiver.example.org/path";
  for (const [address, family] of [["169.254.169.254", 4], ["10.0.0.1", 4], ["100.100.100.200", 4],
    ["::ffff:169.254.169.254", 6], ["fe80::1", 6], ["fc00::1", 6], ["2002::1", 6], ["192.0.2.1", 4]]) {
    await assert.rejects(resolveWebhookDestination(url, async () => [{ address: "8.8.8.8", family: 4 }, { address, family }]), /only to public/);
  }
  assert.equal((await resolveWebhookDestination(url, async () => [{ address: "2606:4700::1", family: 6 }])).address, "2606:4700::1");
  const disabled = process.env.SEED_WEBHOOK_LOCAL_RECEIVER;
  process.env.SEED_WEBHOOK_LOCAL_RECEIVER = "0";
  try { assert.throws(() => parseWebhookDestination(receiverOrigin + "/webhook")); }
  finally { process.env.SEED_WEBHOOK_LOCAL_RECEIVER = disabled; }
});

test("commits a minimal outbox with real orders and dispatch, rolls back and filters without duplicate events", async () => {
  owner();
  const { confirmFulfillmentOrderAction } = require("../actions/order-workflow.ts");
  const { createWarehousePackageAction, updateWarehousePackageAction } = require("../actions/packing.ts");
  const { appendIntegrationEvent } = require("../lib/integration-events.ts");
  const operation = () => ({ warehouseId, operationId: randomUUID() });
  const productId = fixture.businesses.a.productId;
  const order = (qty) => ({ ...operation(), lines: [{ productId, quantity: qty }] });
  const input = order(4);
  const first = await confirmFulfillmentOrderAction(input);
  assert.equal(first.error, null);
  assert.equal((await confirmFulfillmentOrderAction(input)).applied, false);
  assert.equal(await db.integrationEvent.count({ where: { businessId, operationId: input.operationId } }), 1);
  const rollback = randomUUID();
  await assert.rejects(db.$transaction(async (tx) => {
    await appendIntegrationEvent(tx, { businessId, warehouseId, operationId: rollback, type: "order.confirmed", entityId: first.id, orderId: first.id });
    throw new Error("rollback fixture");
  }), /rollback fixture/);
  assert.equal(await db.integrationEvent.count({ where: { businessId, operationId: rollback } }), 0);

  const filtered = await register("/webhook", { orderId: first.id, eventTypes: ["package.packed", "package.shipped", "package.delivered"], delaySeconds: 60 });
  const other = await confirmFulfillmentOrderAction(order(1));
  assert.equal(other.error, null);
  const line = await db.fulfillmentOrderLine.findFirstOrThrow({ where: { orderId: first.id } });
  const parcel = await createWarehousePackageAction({ ...operation(), orderId: first.id, lines: [{ lineId: line.id, quantity: 4 }] });
  assert.equal(parcel.error, null);
  const pack = () => updateWarehousePackageAction({ ...operation(), packageId: parcel.id, change: "pack" });
  assert.equal((await pack()).error, null);
  const ship = { ...operation(), packageId: parcel.id, change: "ship", shippedOn: "2026-12-01", carrier: "Fixture", tracking: "PRIVATE-FIXTURE" };
  const shipping = await Promise.all([updateWarehousePackageAction(ship), updateWarehousePackageAction(ship)]);
  assert.ok(shipping.every((result) => result.error === null));
  assert.equal(shipping.filter((result) => result.applied).length, 1);
  const delivery = (quantity) => updateWarehousePackageAction({
    ...operation(), packageId: parcel.id, change: "deliver", deliveredOn: "2026-12-02", lines: [{ lineId: line.id, quantity }],
  });
  assert.equal((await delivery(1)).error, null);
  assert.equal(await db.integrationEvent.count({ where: { businessId, type: "package.delivered" } }), 0);
  assert.equal((await delivery(3)).error, null);
  const rows = await db.integrationJob.findMany({ where: { queueId: filtered }, include: { event: true } });
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(row.event.orderId, first.id);
    assert.equal(row.nextRunAt.getTime() - row.event.occurredAt.getTime(), 60_000);
  }
  assert.ok(!JSON.stringify(rows).includes("PRIVATE-FIXTURE"));
  await startWorker();
  const committed = await db.integrationEvent.findUniqueOrThrow({
    where: { businessId_type_operationId: { businessId, type: "order.confirmed", operationId: input.operationId } },
  });
  const saved = JSON.parse(readFileSync(path.join(directory, committed.id + ".json"), "utf8"));
  assert.deepEqual(Object.keys(saved.data).sort(), ["entityId", "orderId", "warehouseId"]);
  assert.equal(saved.id, committed.id);
  assert.equal(saved.occurredAt, committed.occurredAt.toISOString());
  await actions.setWebhookPausedAction({ businessId, subscriptionId: filtered, paused: true });
});

test("recovers an abandoned lease, retries, rejects unsigned and redirected requests and deduplicates replay", async () => {
  owner();
  const id = await register("/retry");
  const requestId = randomUUID();
  const [first, duplicate] = await Promise.all([testDelivery(id, 60, requestId), testDelivery(id, 60, requestId)]);
  assert.equal(first.error, null);
  assert.deepEqual(first.data, duplicate.data);
  const delivery = first.data.id;
  await startWorker();
  const scheduled = await job(delivery);
  assert.equal(scheduled.status, "READY");
  assert.equal(scheduled.attempts.length, 0);
  assert.equal(scheduled.nextRunAt.getTime() - scheduled.event.occurredAt.getTime(), 60_000);
  await due(delivery);

  const [a, b] = await Promise.all([queue.claimIntegrationJob(db, handlers, businessId), queue.claimIntegrationJob(db, handlers, businessId)]);
  assert.equal([a, b].filter((row) => row?.id === delivery).length, 1);
  await db.integrationJob.update({ where: { id: delivery }, data: { leaseUntil: new Date(Date.now() - 100) } });
  await startWorker();
  assert.equal((await job(delivery)).attempts[0].status, "LEASE_EXPIRED");
  await due(delivery);
  await startWorker();
  const retried = await job(delivery);
  assert.equal(retried.status, "READY");
  assert.equal(retried.attempts[1].httpStatus, 503);
  assert.ok(retried.nextRunAt.getTime() >= retried.attempts[1].finishedAt.getTime() + 30_000);
  await due(delivery);
  await startWorker();
  const sent = await job(delivery);
  assert.equal(sent.status, "SUCCEEDED");
  const original = readFileSync(path.join(directory, sent.eventId + ".json"), "utf8");
  const replayArgs = { businessId, subscriptionId: id, deliveryId: delivery, cycle: 1 };
  const replays = await Promise.all([actions.replayWebhookAction(replayArgs), actions.replayWebhookAction(replayArgs)]);
  assert.equal(replays.filter((result) => result.data?.queued).length, 1);
  await startWorker();
  assert.equal((await job(delivery)).cycle, 2);
  assert.equal((await job(delivery)).eventId, sent.eventId);
  assert.equal(readFileSync(path.join(directory, sent.eventId + ".json"), "utf8"), original);
  assert.equal(readdirSync(directory).filter((file) => file === sent.eventId + ".json").length, 1);
  assert.equal((await fetch(receiverOrigin + "/webhook", { method: "POST", body: "{}" })).status, 401);

  const redirect = await register("/redirect");
  const redirected = await testDelivery(redirect);
  await startWorker();
  const rejected = await job(redirected.data.id);
  assert.equal(rejected.status, "FAILED");
  assert.equal(rejected.attempts[0].httpStatus, 307);
  assert.ok(!readdirSync(directory).includes(rejected.eventId + ".json"));
});

test("pause holds pending work, and a verified local recipient gets one email on final failure", async () => {
  const { owner } = await db.business.findUniqueOrThrow({ where: { id: "demo-local-auth-business-a" }, include: { owner: true } });
  const b = fixture.businesses.b;
  await db.businessUser.create({ data: { businessId: b.id, userId: owner.id, role: "BUSINESS_OWNER" } });
  session.setSession(owner.userId, b.id, { email: "webhook-owner@seed.test", email_confirmed_at: new Date().toISOString() });
  const id = await register("/fail", { businessId: b.id, warehouseId: "default:" + b.id, alert: true });
  const target = { businessId: b.id, subscriptionId: id };
  assert.equal((await actions.setWebhookPausedAction({ ...target, paused: true })).data.paused, true);
  const delivery = (await testDelivery(id, 0, randomUUID(), b.id)).data.id;
  await startWorker(b.id);
  assert.equal((await job(delivery)).attempts.length, 0);
  assert.equal((await actions.setWebhookPausedAction({ ...target, paused: false })).data.paused, false);
  for (let attempt = 0; attempt < 4; attempt++) {
    await due(delivery);
    await startWorker(b.id);
  }
  const failed = await job(delivery);
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.attempts.length, 4);
  const notice = await db.notification.findUniqueOrThrow({ where: { id: "webhook-failure-" + delivery } });
  assert.equal(notice.type, "SYSTEM_ALERT");
  const history = await actions.getWebhookHistoryAction(target);
  assert.equal(history.data.rows.find((row) => row.id === delivery).status, "FAILED");
  assert.equal(history.data.rows.find((row) => row.kind === "WEBHOOK_FAILURE_EMAIL").resultCode, "MAIL_SENT");

  let messages = [];
  for (let i = 0; i < 8 && !messages.length; i++) {
    const mail = await fetch("http://127.0.0.1:55434/api/v1/messages?limit=100", { signal: AbortSignal.timeout(2000) });
    assert.equal(mail.status, 200);
    messages = (await mail.json()).messages.filter((message) => message.MessageID === `webhook-${delivery}@seed.test`);
    if (!messages.length) await wait(150);
  }
  assert.equal(messages.length, 1);
  assert.equal(messages[0].To[0].Address, "webhook-owner@seed.test");
  assert.equal(messages[0].Subject, "SEED webhook delivery failed");
  await actions.setWebhookPausedAction({ ...target, paused: true });
});

test("the worker rechecks the subscription operator's business authority at send time", async () => {
  const employee = fixture.users["employee-a"];
  const memberKey = { businessId_userId: { businessId, userId: employee.id } };
  await db.businessUser.update({ where: memberKey, data: { role: "BUSINESS_OWNER" } });
  session.setSession(employee.userId, businessId);
  const subscription = await register();
  const { data } = await testDelivery(subscription);
  await db.businessUser.update({ where: memberKey, data: { isActive: false } });
  await startWorker();
  const rejected = await job(data.id);
  assert.equal(rejected.status, "FAILED");
  assert.equal(rejected.resultCode, "SCOPE_DENIED");
  assert.ok(!readdirSync(directory).includes(rejected.eventId + ".json"));
});
