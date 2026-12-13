/* eslint-disable @typescript-eslint/no-require-imports -- Install session hooks before importing the server actions. */
const assert = require("node:assert/strict");
const { randomUUID, randomBytes } = require("node:crypto");
const { execFile } = require("node:child_process");
const { mkdtempSync, readdirSync, readFileSync } = require("node:fs");
const { once } = require("node:events");
const path = require("node:path");
const { promisify } = require("node:util");
const { createClient } = require("@supabase/supabase-js");
const { before, after, test } = require("node:test");
const { openWorkspaceDatabase, verifyWorkspaceAuth } = require("../scripts/workspace-services.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const { createReceiver } = require("../scripts/webhook-receiver.cjs");
const session = require("./action-context.cjs");

const run = promisify(execFile);
const workspace = path.join(__dirname, "..");
let hooks, db, appDb, actions, stock, schedules, automation, worker, notifications;

before(async () => {
  db = await openWorkspaceDatabase();
  const mock = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({ "@/supabase/server": mock, "next/headers": mock, "next/cache": mock });
  appDb = require("../prisma/client.ts").default;
  actions = require("../actions/automations.ts");
  notifications = require("../actions/notifications.ts");
  stock = require("../lib/stock-operation.ts");
  schedules = require("../lib/automation/schedule.ts");
  automation = require("../lib/automation/worker.ts");
  worker = require("../lib/integration-worker.ts");
});

after(async () => {
  await Promise.all([db?.$disconnect(), appDb?.$disconnect()]);
  hooks?.deregister();
});

function ok(response) {
  assert.equal(response.error, null);
  return response.data;
}

async function fixture() {
  const data = await seedWorkspaceFixtures(db, "automation-" + randomUUID());
  const { id: businessId, customerId, productId } = data.businesses.a;
  const owner = data.users["owner-a"];
  session.setSession(owner.userId, businessId);
  return { data, businessId, customerId, productId, owner, warehouseId: "default:" + businessId };
}

function stockRule(context, options = {}) {
  return {
    name: "Low stock alert", warehouseId: context.warehouseId, trigger: "inventory.decreased", productId: context.productId,
    availableAtMost: 3, delayMinutes: 0, actions: [{ kind: "notify" }], ...options,
  };
}

async function draft(context, definition) {
  const scope = { businessId: context.businessId, ruleId: randomUUID(), expectedVersion: 0 };
  const returned = ok(await actions.saveAutomationRuleAction({ ...scope, definition }));
  assert.equal(returned.id, scope.ruleId);
  return { ...scope, expectedVersion: returned.version };
}

async function version(scope, number = scope.expectedVersion) {
  return db.automationVersion.findUniqueOrThrow({ where: { ruleId_version: { ruleId: scope.ruleId, version: number } } });
}

const enable = (scope) => actions.setAutomationEnabledAction({ ...scope, enabled: true }).then(ok);
const disable = (scope) => actions.setAutomationEnabledAction({ ...scope, enabled: false }).then(ok);
const poll = (context) => worker.runNextIntegrationJob(db, automation.automationHandlers, context.businessId);
async function drain(context) { while (await poll(context)) { /* Drain only this fixture business. */ } }
const jobs = (row) => db.integrationJob.findMany({ where: { queueId: row.id }, include: { event: true, attempts: true } });
const noticeCount = (context) => db.notification.count({ where: { businessId: context.businessId, administratorOnly: true } });
const updateStock = (context, availableQty) => db.inventory.update({
  where: { productId_warehouseId: { productId: context.productId, warehouseId: context.warehouseId } },
  data: { availableQty, quantity: context.reservedQty + availableQty },
});

test("stock threshold dry run and duplicate operations create one private notification", async () => {
  const context = await fixture();
  const definition = stockRule(context);
  const scope = await draft(context, definition);
  const saved = await version(scope);
  const preview = ok(await actions.previewAutomationAction({ businessId: context.businessId, definition }));
  assert.equal(preview.source, "Sample low-stock event");
  assert.equal(preview.count, 1);
  assert.equal((await jobs(saved)).length, 0);
  assert.equal(await noticeCount(context), 0);
  await enable(scope);
  const movement = {
    businessId: context.businessId, productId: context.productId, warehouseId: context.warehouseId, actorId: context.owner.id,
    operationId: randomUUID(), quantityDelta: -6, reference: "automation fixture withdrawal",
  };
  const results = await Promise.all([1, 2].map(() => db.$transaction((tx) => stock.applyPhysicalStockOperation(tx, movement))));
  assert.equal(results.filter(({ applied }) => applied).length, 1);
  assert.equal(results[0].movement.id, results[1].movement.id);
  const runWorker = () => run(process.execPath, ["scripts/automation-worker.cjs", "--once", "--business", context.businessId],
    { cwd: workspace, timeout: 30_000 });
  await Promise.all([runWorker(), runWorker()]);
  await runWorker();
  const completed = await jobs(saved);
  assert.deepEqual(completed.map(({ resultCode }) => resultCode).sort(), ["NOTIFIED", "QUEUED_ACTIONS"]);
  assert.equal(await noticeCount(context), 1);
  const alert = await db.notification.findFirstOrThrow({ where: { businessId: context.businessId, administratorOnly: true } });
  assert.equal((await notifications.getNotificationsAction()).data.some(({ id }) => id === alert.id), true);

  const employee = context.data.users["employee-a"];
  const member = await db.businessUser.findUniqueOrThrow({ where: { businessId_userId: {
    businessId: context.businessId, userId: employee.id,
  } } });
  await db.warehouseGrant.create({ data: { businessId: context.businessId, warehouseId: context.warehouseId, memberId: member.id, canView: true } });
  const ordinary = await db.notification.create({ data: { businessId: context.businessId, title: "Ordinary fixture alert",
    message: "Visible to warehouse viewers", type: "SYSTEM_ALERT" } });
  session.setSession(context.data.users["employee-a"].userId, context.businessId);
  assert.match((await actions.getAutomationWorkspaceAction({ businessId: context.businessId })).error, /administrator/);
  assert.deepEqual((await notifications.getNotificationsAction()).data.map(({ id }) => id), [ordinary.id]);
  assert.equal((await notifications.markNotificationAsReadAction(alert.id)).data, null);
  assert.equal((await db.notification.findUniqueOrThrow({ where: { id: alert.id } })).isRead, false);
  const foreign = context.data.businesses.b.id;
  session.setSession(context.data.users["owner-b"].userId, foreign);
  assert.match((await actions.getAutomationHistoryAction({ businessId: foreign, ruleId: scope.ruleId })).error, /access/i);
});

test("daylight-saving transitions preserve one intended occurrence per local day", () => {
  const { nextOccurrence } = schedules;
  const ny = "America/New_York";
  assert.equal(nextOccurrence(new Date("2026-03-08T00:00:00Z"), { time: "02:30", weekdays: false }, ny).toISOString(),
    "2026-03-08T07:00:00.000Z");
  assert.equal(nextOccurrence(new Date("2026-11-01T00:00:00Z"), { time: "01:30", weekdays: false }, ny).toISOString(),
    "2026-11-01T05:30:00.000Z");
  assert.equal(nextOccurrence(new Date("2026-11-01T05:31:00Z"), { time: "01:30", weekdays: false }, ny).toISOString(),
    "2026-11-02T06:30:00.000Z");
  assert.equal(nextOccurrence(new Date("2026-11-06T20:00:00Z"), { time: "09:00", weekdays: true }, ny).toISOString(),
    "2026-11-09T14:00:00.000Z");
});

test("a scheduled run selects only overdue unpaid invoices in scope and preserves financial fields", async () => {
  const context = await fixture();
  const { businessId, warehouseId, customerId } = context;
  assert.match((await actions.setAutomationTimeZoneAction({ businessId, timeZone: "Mars/Unknown" })).error, /IANA/);
  const { timeZone } = ok(await actions.setAutomationTimeZoneAction({ businessId, timeZone: "Asia/Kolkata" }));
  const schedule = { time: "09:00", weekdays: false };
  const now = new Date();
  let due = schedules.nextOccurrence(new Date(now.getTime() - 48 * 60 * 60_000), schedule, timeZone);
  for (let next = schedules.nextOccurrence(due, schedule, timeZone); next <= now; next = schedules.nextOccurrence(due, schedule, timeZone)) due = next;
  assert.equal(due.toISOString().slice(11, 16), "03:30");
  const date = schedules.localDate(due, timeZone);
  const cutoff = new Date(date + "T00:00:00Z");
  const yesterday = new Date(cutoff.getTime() - 86_400_000);
  const otherCustomer = await db.party.create({ data: { businessId, type: "CUSTOMER", name: "Other fixture customer" } });
  const otherWarehouse = await db.warehouse.create({ data: { businessId, name: "Other fixture warehouse", code: "OTHER" } });
  async function sale(changes) {
    return db.sale.create({ data: { businessId, warehouseId, partyId: customerId, status: "CONFIRMED", dueDate: yesterday,
      invoiceNumber: "AUTO-" + randomUUID(), totalAmount: 90, paidAmount: 10, balanceAmount: 80, ...changes } });
  }
  const matches = [await sale({}), await sale({ warehouseId: null, status: "PENDING" })];
  const excluded = [
    await sale({ dueDate: cutoff }), await sale({ paidAmount: 90, balanceAmount: 0 }),
    await sale({ balanceAmount: 10 }), await sale({ status: "CANCELLED" }),
    await sale({ partyId: otherCustomer.id }), await sale({ warehouseId: otherWarehouse.id }),
  ];
  const definition = { name: "Invoice follow-up", warehouseId, trigger: "invoice.overdue", customerId,
    minimumBalance: "25", daysOverdue: 1, schedule, delayMinutes: 0, actions: [{ kind: "notify" }, { kind: "review" }] };
  const scope = await draft(context, definition);
  assert.ok(ok(await actions.previewAutomationAction({ businessId, definition })).count >= 2);
  await enable(scope);
  assert.match((await actions.setAutomationTimeZoneAction({ businessId, timeZone: "UTC" })).error, /disable/i);
  const queue = await version(scope);
  await db.automationVersion.update({ where: { id: queue.id }, data: { nextRunAt: due } });
  await Promise.all([automation.enqueueDueAutomations(db, now, businessId), automation.enqueueDueAutomations(db, now, businessId)]);
  await drain(context);
  const all = await jobs(queue);
  assert.equal(all.length, 5);
  assert.deepEqual(all.filter(({ kind }) => kind === "AUTOMATION_EVALUATE").map(({ event }) => event.payload.localDate), [date]);
  assert.equal(await noticeCount(context), 2);
  for (const original of [...matches, ...excluded]) {
    const saved = await db.sale.findUniqueOrThrow({ where: { id: original.id } });
    assert.equal(Boolean(saved.collectionReviewRequestedAt), matches.includes(original));
    for (const amount of ["totalAmount", "paidAmount", "balanceAmount"]) assert.ok(saved[amount].equals(original[amount]));
    assert.equal(saved.status, original.status);
  }
  assert.equal(await db.transaction.count({ where: { businessId } }), 0);
  assert.ok((await version(scope)).nextRunAt > now);
});

test("disabling and replacing rules cancels pending jobs; automation events cannot fan out", async () => {
  const context = { ...await fixture(), reservedQty: 2 };
  const definition = stockRule(context, { delayMinutes: 60 });
  const scope = await draft(context, definition);
  await enable(scope);
  const first = await version(scope);
  await updateStock(context, 3);
  assert.equal(await poll(context), true);
  const queued = (await jobs(first)).find(({ kind }) => kind === "AUTOMATION_ACTION");
  assert.equal(queued.status, "READY");
  assert.equal(await db.integrationJob.count({ where: { eventId: queued.eventId, kind: "AUTOMATION_EVALUATE" } }), 0);
  await db.integrationJob.create({ data: { businessId: context.businessId, queueId: first.id, eventId: queued.eventId, kind: "AUTOMATION_EVALUATE" } });
  assert.equal(await poll(context), true);
  assert.ok((await jobs(first)).some(({ resultCode }) => resultCode === "LOOP_BLOCKED"));
  await disable(scope);
  assert.equal((await db.integrationJob.findUniqueOrThrow({ where: { id: queued.id } })).resultCode, "RULE_INACTIVE");
  await updateStock(context, 8);
  await updateStock(context, 2);
  assert.equal((await jobs(first)).length, 3);
  await enable(scope);
  const second = { ...scope, expectedVersion: 2 };
  const secondQueue = await version(second);
  await updateStock(context, 8);
  await updateStock(context, 1);
  await drain(context);
  assert.equal((await jobs(secondQueue)).find(({ kind }) => kind === "AUTOMATION_ACTION").status, "READY");
  const updated = ok(await actions.saveAutomationRuleAction({ ...second, definition: { ...definition, delayMinutes: 0 } }));
  assert.equal(updated.version, 3);
  assert.ok((await jobs(secondQueue)).some(({ resultCode }) => resultCode === "RULE_INACTIVE"));
  assert.equal(await noticeCount(context), 0);
});

test("invalid filters and revoked operators cannot produce partial effects", async () => {
  const context = { ...await fixture(), reservedQty: 2 };
  const definition = stockRule(context);
  const input = { businessId: context.businessId, ruleId: randomUUID(), expectedVersion: 0 };
  assert.match((await actions.saveAutomationRuleAction({ ...input, definition: { ...definition, availableAtMost: -1 } })).error, /greater|minimum/i);
  const foreign = context.data.businesses.b;
  assert.match((await actions.saveAutomationRuleAction({ ...input, definition: { ...definition, productId: foreign.productId } })).error, /tracked product/);
  const scope = await draft(context, definition);
  await enable(scope);
  await updateStock(context, 2);
  // Let evaluation finish, then revoke the initiating user before its action runs.
  assert.equal(await poll(context), true);
  await db.user.update({ where: { id: context.owner.id }, data: { isActive: false } });
  await drain(context);
  const saved = await version(scope);
  const denied = (await jobs(saved)).find(({ kind }) => kind === "AUTOMATION_ACTION");
  assert.equal(denied.resultCode, "SCOPE_DENIED");
  assert.equal(await noticeCount(context), 0);
  await db.user.update({ where: { id: context.owner.id }, data: { isActive: true } });
  await Promise.all([1, 2].map(() => actions.retryAutomationJobAction({ ...scope, jobId: denied.id }).then(ok)));
  await drain(context);
  const retried = (await jobs(saved)).find(({ id }) => id === denied.id);
  assert.equal(retried.cycle, 2);
  assert.equal(retried.resultCode, "NOTIFIED");
  assert.equal(await noticeCount(context), 1);
});

test("filtered jobs send once to Mailpit and retry the same signed event at the sandbox receiver",
  { skip: process.env.SEED_AUTOMATION_TEST_DELIVERY !== "1" }, async (t) => {
    const { verifyAlertRecipient } = require("../lib/webhooks/mail.ts");
    const { sealConnectionSecret } = require("../lib/connections/credential-vault.ts");
    const { webhookBinding } = require("../lib/webhooks/worker.ts");
    await verifyWorkspaceAuth();
    const { auth } = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const email = `automation-${randomUUID()}@seed.test`;
    const { data, error } = await auth.admin.createUser({ email, email_confirm: true });
    assert.ifError(error);
    assert.ok(data.user);
    const authId = data.user.id;
    t.after(async () => { assert.ifError((await auth.admin.deleteUser(authId)).error); });
    const { businessId, productId, owner } = await fixture();
    await db.user.update({ where: { id: owner.id }, data: { userId: authId } });
    assert.equal(await verifyAlertRecipient(authId), email);
    session.setSession(authId, businessId, { email, email_confirmed_at: data.user.email_confirmed_at });
    const warehouse = await db.warehouse.create({ data: { businessId, name: "Automation delivery fixture", code: "AUTO-" + randomUUID() } });
    const context = { businessId, warehouseId: warehouse.id, productId, reservedQty: 0 };
    await db.inventory.create({ data: { businessId, warehouseId: context.warehouseId, productId: context.productId, quantity: 8, availableQty: 8 } });
    const secret = randomBytes(32).toString("base64url");
    const queue = await db.integrationQueue.create({ data: { businessId } });
    await db.webhookSubscription.create({ data: { id: queue.id, businessId, warehouseId: warehouse.id, name: "Automation sandbox callback",
      destination: "http://127.0.0.1:55440/retry", eventTypes: ["order.confirmed"], operatorAuthId: authId,
      sealedSecret: sealConnectionSecret({ secret }, webhookBinding(businessId, queue.id)) } });
    const folder = mkdtempSync(path.join(workspace, ".workspace", "automation-receiver-"));
    const receiver = createReceiver(secret, folder);
    try {
      receiver.listen(55440, "127.0.0.1");
      await once(receiver, "listening");
      const scope = await draft(context, stockRule(context, { availableAtMost: 2, actions: [
        { kind: "email", recipient: email }, { kind: "webhook", subscriptionId: queue.id }, { kind: "notify" },
      ] }));
      await enable(scope);
      const ruleVersion = await version(scope);
      await updateStock(context, 5);
      await drain(context);
      assert.deepEqual((await jobs(ruleVersion)).map(({ resultCode }) => resultCode), ["NO_MATCH"]);
      await updateStock(context, 2);
      await drain(context);
      const results = await jobs(ruleVersion);
      const mail = results.find(({ resultCode }) => resultCode === "MAIL_SENT");
      assert.ok(mail, JSON.stringify(results.map(({ resultCode }) => resultCode)));
      const webhook = results.find(({ resultCode }) => resultCode === "HTTP_RETRY");
      assert.ok(webhook);
      await db.integrationJob.update({ where: { id: webhook.id }, data: { nextRunAt: new Date(Date.now() - 1000) } });
      await drain(context);
      const completed = (await jobs(ruleVersion)).find(({ id }) => id === webhook.id);
      assert.equal(completed.resultCode, "ACCEPTED");
      assert.equal(completed.attempts.length, 2);
      assert.deepEqual(readdirSync(folder), [webhook.eventId + ".json"]);
      const body = JSON.parse(readFileSync(path.join(folder, webhook.eventId + ".json"), "utf8"));
      assert.equal(body.id, webhook.eventId);
      assert.equal(body.type, "inventory.decreased");
      assert.deepEqual([body.data.previous, body.data.available], [5, 2]);
      const inbox = await fetch("http://127.0.0.1:55434/api/v1/messages?limit=40");
      assert.equal(inbox.status, 200);
      const { messages } = await inbox.json();
      assert.equal(messages.filter((item) => item.MessageID?.includes("automation-" + mail.eventId)).length, 1);
      const alerts = await noticeCount(context);
      await db.integrationQueue.update({ where: { id: queue.id }, data: { paused: true } });
      await updateStock(context, 8);
      await updateStock(context, 1);
      await drain(context);
      assert.ok((await jobs(ruleVersion)).some(({ resultCode }) => resultCode === "WEBHOOK_UNAVAILABLE"));
      assert.equal(await noticeCount(context), alerts);
      assert.equal((await jobs(ruleVersion)).filter(({ resultCode }) => resultCode === "MAIL_SENT").length, 1);
      assert.equal(readdirSync(folder).length, 1);
    } finally {
      if (receiver.listening) await new Promise((resolve) => receiver.close(resolve));
    }
  });
