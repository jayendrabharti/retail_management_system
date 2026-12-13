/* eslint-disable @typescript-eslint/no-require-imports -- Register the simulated local session before loading the server actions. */
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { before, after, test } = require("node:test");
const path = require("node:path");
const { openWorkspaceDatabase } = require("../scripts/workspace-services.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const session = require("./action-context.cjs");

let db, appDb, hooks, actions, engine, examples, billing, orders, documents, automation, durable;
before(async () => {
  db = await openWorkspaceDatabase();
  const mock = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({ "@/supabase/server": mock, "next/headers": mock, "next/cache": mock });
  appDb = require("../prisma/client.ts").default;
  actions = require("../actions/formulas.ts");
  engine = require("../lib/formulas/engine.ts");
  examples = require("../lib/formulas/contracts.ts").formulaExamples;
  billing = require("../actions/dropship.ts");
  orders = require("../actions/order-workflow.ts");
  documents = require("../actions/documents.ts");
  automation = { ...require("../actions/automations.ts"), ...require("../lib/automation/worker.ts") };
  durable = require("../lib/integration-worker.ts");
});
after(async () => {
  await Promise.all([db?.$disconnect(), appDb?.$disconnect()]);
  hooks?.deregister();
});

function ok(response) { assert.equal(response.error, null); return response.data ?? response; }
async function fixture() {
  const seed = await seedWorkspaceFixtures(db, "formula-" + randomUUID());
  const { id: businessId, productId, customerId } = seed.businesses.a;
  const warehouseId = "default:" + businessId;
  session.setSession(seed.users["owner-a"].userId, businessId);
  return { seed, businessId, warehouseId, productId, customerId };
}
const place = (ctx) => ({ businessId: ctx.businessId, warehouseId: ctx.warehouseId });
const policyScope = (ctx, purpose) => ({ ...place(ctx), purpose });
const definition = (purpose, expression = examples[purpose], customerId) => ({
  name: purpose === "DISCOUNT" ? "Fixture discount" : "Fixture monthly fee", expression, customerId,
  ...(purpose === "OVERDUE_FEE" ? { feeLimit: "25.00" } : {}),
});
const save = (ctx, purpose, version, def = definition(purpose), requestId = randomUUID()) => actions.saveFinanceFormulaAction({
  ...policyScope(ctx, purpose), expectedLatest: version, requestId, definition: def,
});
const change = (ctx, purpose, expectedLatest, expectedActive, action, targetVersion) => actions.changeFinanceFormulaAction({
  ...policyScope(ctx, purpose), expectedLatest, expectedActive, action, targetVersion,
});
async function configure(ctx, purpose, def) {
  const { version } = ok(await save(ctx, purpose, 0, def));
  return ok(await change(ctx, purpose, version, null, "publish", version));
}
const validDiscount = { subtotal: "1000.00", quantity: 1, eligible: true };
const day = 86_400_000;
const past = () => new Date(Date.now() - 7 * day).toISOString().slice(0, 10);
const future = () => new Date(Date.now() + 7 * day).toISOString().slice(0, 10);
const readSale = (id) => db.sale.findUniqueOrThrow({ where: { id }, include: { items: true } });
const saleInput = (ctx, overrides = {}, line = {}) => ({
  warehouseId: ctx.warehouseId, customerId: ctx.customerId, operationId: randomUUID(), dueDate: past(),
  lines: [{ productId: ctx.productId, mode: "WAREHOUSE", quantity: 1, unitPrice: "1000.00", taxRate: "0", ...line }], ...overrides,
});
async function sale(ctx, overrides, line) {
  return readSale(ok(await billing.createMixedSaleAction(saleInput(ctx, overrides, line))).id);
}
const saleScope = (ctx, row) => ({ ...place(ctx), saleId: row.id });
const previewFee = async (ctx, row) => ok(await actions.previewFormulaFeeAction(saleScope(ctx, row)));
const payments = async (ctx, row, amount) => billing.recordCommercialPaymentAction({ warehouseId: ctx.warehouseId,
  documentId: row.id, document: "sale", amount, operationId: randomUUID() });
const applications = (ctx, row) => db.financeFormulaApplication.findMany({ where: { businessId: ctx.businessId, saleId: row.id },
  include: { version: true }, orderBy: { createdAt: "asc" } });
const approveFee = (ctx, row, review) => actions.postFormulaFeeAction({
  ...saleScope(ctx, row), period: review.period, token: review.quote.token,
});

test("typed decimal examples round half up and enforce eligibility and expression limits", () => {
  const saleDef = definition("DISCOUNT");
  assert.equal(engine.calculateFormula("DISCOUNT", saleDef, validDiscount).amount, "100.00");
  assert.equal(engine.calculateFormula("DISCOUNT", saleDef, { ...validDiscount, subtotal: "0.05" }).amount, "0.01");
  assert.equal(engine.calculateFormula("DISCOUNT", saleDef, { ...validDiscount, eligible: false }).amount, "0.00");
  const feeDef = definition("OVERDUE_FEE");
  const normalFee = { balance: "1000.00", daysOverdue: 15, alreadyCharged: false };
  assert.equal(engine.calculateFormula("OVERDUE_FEE", feeDef, normalFee).amount, "20.00");
  for (const change of [{ balance: "0.00" }, { daysOverdue: 0 }, { alreadyCharged: true }]) {
    assert.equal(engine.calculateFormula("OVERDUE_FEE", feeDef, { ...normalFee, ...change }).amount, "0.00");
  }
  const overnested = JSON.stringify(Array.from({ length: 12 }).reduce((child) => ["+", "1", child], "1"));
  const many = JSON.stringify(Array.from({ length: 6 }).reduce((child) => ["+", child, child], "1"));
  for (const expression of ['["call","fetch","subtotal"]', '["+", true, "1"]', '["/", "1", "0"]',
    '{"code":"process.exit()"}', '["*", 1.25, "subtotal"]', '"hasBalance"', overnested, many]) {
    assert.throws(() => engine.compileFormula("DISCOUNT", definition("DISCOUNT", expression)), engine.FormulaError);
  }
  assert.throws(() => engine.calculateFormula("DISCOUNT", definition("DISCOUNT", '["*", "1000000000", "1000000000"]'), validDiscount), /numeric limit/);
  assert.throws(() => engine.calculateFormula("DISCOUNT", definition("DISCOUNT", '["+", "1", "subtotal"]'), validDiscount), /subtotal/);
  assert.throws(() => engine.calculateFormula("OVERDUE_FEE", definition("OVERDUE_FEE", '"balance"'), normalFee), /configured limit/);
});

test("publication, customer scope, precedence, proration and reverting preserve earlier sale records", async () => {
  const ctx = await fixture();
  const form = definition("DISCOUNT", examples.DISCOUNT, ctx.customerId);
  const request = randomUUID();
  const drafts = await Promise.all([save(ctx, "DISCOUNT", 0, form, request), save(ctx, "DISCOUNT", 0, form, request)]);
  assert.deepEqual(drafts.map(ok).map(({ version }) => version), [1, 1]);
  const beforePublish = await sale(ctx);
  assert.equal(beforePublish.totalAmount.toFixed(2), "1000.00");
  ok(await change(ctx, "DISCOUNT", 1, null, "publish", 1));
  const input = saleInput(ctx, {}, { quantity: 2, unitPrice: "500.00" });
  const first = await readSale(ok(await billing.createMixedSaleAction(input)).id);
  assert.equal(first.discountAmount.toFixed(2), "100.00");
  assert.equal(first.totalAmount.toFixed(2), "900.00");
  const recorded = (await applications(ctx, first))[0];
  assert.equal(recorded.version.version, 1);
  assert.equal(recorded.inputs.subtotal, "1000.00");

  assert.equal((await sale(ctx, {}, { discount: "0" })).discountAmount.toFixed(2), "0.00");
  assert.equal((await sale(ctx, {}, { discount: "20" })).discountAmount.toFixed(2), "200.00");
  const customer = await db.party.create({ data: { businessId: ctx.businessId, name: "Other invoice customer", type: "CUSTOMER" } });
  assert.equal((await sale(ctx, { customerId: customer.id })).discountAmount.toFixed(2), "0.00");
  await db.product.update({ where: { id: ctx.productId }, data: { discountRate: 15 } });
  const catalog = await sale(ctx);
  assert.equal(catalog.discountAmount.toFixed(2), "150.00");
  assert.equal((await applications(ctx, catalog)).length, 0);
  await db.product.update({ where: { id: ctx.productId }, data: { discountRate: 0 } });

  ok(await save(ctx, "DISCOUNT", 1, { ...form, expression: '["*", "subtotal", "0.05"]' }));
  assert.equal((await sale(ctx)).discountAmount.toFixed(2), "100.00");
  ok(await change(ctx, "DISCOUNT", 2, 1, "publish", 2));
  assert.equal((await sale(ctx)).discountAmount.toFixed(2), "50.00");
  const duplicate = ok(await billing.createMixedSaleAction(input));
  assert.equal(duplicate.id, first.id);
  assert.equal(duplicate.applied, false);
  assert.equal((await readSale(first.id)).totalAmount.toFixed(2), "900.00");
  const cancelled = await orders.updateFulfillmentLineAction({ warehouseId: ctx.warehouseId, operationId: randomUUID(),
    change: "cancel", lineId: first.items[0].fulfillmentLineId, quantity: 1 });
  assert.equal(cancelled.error, null);
  assert.equal((await readSale(first.id)).discountAmount.toFixed(2), "50.00");
  assert.equal((await applications(ctx, first))[0].amount.toFixed(2), "100.00");
  ok(await change(ctx, "DISCOUNT", 2, 2, "revert", 1));
  assert.equal((await sale(ctx)).discountAmount.toFixed(2), "100.00");
  ok(await change(ctx, "DISCOUNT", 2, 1, "deactivate"));
  assert.equal((await sale(ctx)).discountAmount.toFixed(2), "0.00");
  const history = ok(await actions.getFinanceFormulaAction(policyScope(ctx, "DISCOUNT")));
  assert.deepEqual(history.versions.map(({ version }) => version), [2, 1]);
  assert.deepEqual(new Set(history.changes.map(({ action }) => action)), new Set(["PUBLISH", "REVERT", "DEACTIVATE"]));
});

test("invalid and unauthorized requests fail atomically, including runtime calculation failure", async () => {
  const ctx = await fixture();
  const scope = policyScope(ctx, "DISCOUNT");
  assert.match((await save(ctx, "DISCOUNT", 0, definition("DISCOUNT", '["network", "subtotal"]'))).error, /not allowed/);
  const deep = JSON.stringify(Array.from({ length: 11 }).reduce((child) => ["+", "1", child], "1"));
  assert.match((await save(ctx, "DISCOUNT", 0, definition("DISCOUNT", deep))).error, /nesting/);
  assert.equal(await db.financeFormula.count({ where: { businessId: ctx.businessId } }), 0);
  assert.match((await save(ctx, "DISCOUNT", 0, definition("DISCOUNT", examples.DISCOUNT, ctx.seed.businesses.b.customerId))).error, /customer/);
  session.setSession(ctx.seed.users["employee-a"].userId, ctx.businessId);
  assert.match((await actions.testFinanceFormulaAction({ ...scope, definition: definition("DISCOUNT"), values: validDiscount })).error, /administrator/);
  assert.ok((await save(ctx, "DISCOUNT", 0)).error);
  session.setSession(ctx.seed.users["owner-a"].userId, ctx.businessId);
  await configure(ctx, "DISCOUNT", definition("DISCOUNT", '["/", "subtotal", ["-", "quantity", "1"]]'));
  const inventory = () => db.inventory.findUniqueOrThrow({ where: { productId_warehouseId: { productId: ctx.productId, warehouseId: ctx.warehouseId } } });
  const beforeStock = await inventory();
  const rejected = await billing.createMixedSaleAction(saleInput(ctx));
  assert.match(rejected.error, /Division by zero/);
  assert.equal(await db.sale.count({ where: { businessId: ctx.businessId } }), 0);
  assert.equal(await db.transaction.count({ where: { businessId: ctx.businessId } }), 0);
  assert.equal(await db.financeFormulaApplication.count({ where: { businessId: ctx.businessId } }), 0);
  assert.equal((await inventory()).reservedQty, beforeStock.reservedQty);
});

test("manual fees handle paid, not-due and charged invoices and post separate retry-safe charges and receipts", async () => {
  const ctx = await fixture();
  const overdue = await sale(ctx);
  const notDue = await sale(ctx, { dueDate: future() });
  const paid = await sale(ctx);
  const changed = await sale(ctx);
  ok(await payments(ctx, paid, "1000.00"));
  assert.equal((await previewFee(ctx, overdue)).code, "FEE_INACTIVE");
  const document = { kind: "INVOICE", sourceType: "SALE", sourceId: overdue.id, warehouseId: ctx.warehouseId };
  const clean = ok(await documents.getDocumentSourceAction(document));
  const issued = ok(await documents.issueDocumentAction({ ...document, operationId: randomUUID(),
    sourceVersion: clean.sourceVersion, templateId: null, templateVersion: 1 }));
  const snapshot = await db.issuedDocument.findUniqueOrThrow({ where: { id: issued.id } });
  await configure(ctx, "OVERDUE_FEE");
  assert.equal((await previewFee(ctx, notDue)).code, "FEE_NOT_DUE");
  assert.equal((await previewFee(ctx, paid)).code, "FEE_PAID");
  const old = await previewFee(ctx, changed);
  ok(await payments(ctx, changed, "10.00"));
  assert.match((await approveFee(ctx, changed, old)).error, /changed/);
  assert.equal((await applications(ctx, changed)).length, 0);
  const disabledAccount = await db.account.create({
    data: { businessId: ctx.businessId, accountType: "REVENUE", name: "Overdue Fee Revenue", isActive: false },
  });
  assert.match((await approveFee(ctx, changed, await previewFee(ctx, changed))).error, /Activate the Overdue Fee Revenue/);
  assert.equal((await applications(ctx, changed)).length, 0);
  assert.equal(await db.transaction.count({ where: { businessId: ctx.businessId, type: "ADJUSTMENT" } }), 0);
  await db.account.update({ where: { id: disabledAccount.id }, data: { isActive: true } });

  const review = await previewFee(ctx, overdue);
  assert.equal(review.quote.amount, "20.00");
  const posted = await Promise.all([approveFee(ctx, overdue, review), approveFee(ctx, overdue, review)]);
  const outcomes = posted.map(ok);
  assert.deepEqual(new Set(outcomes.map(({ code }) => code)), new Set(["FEE_POSTED", "FEE_ALREADY_CHARGED"]));
  assert.equal(outcomes[0].id, outcomes[1].id);
  const [fee] = await applications(ctx, overdue);
  assert.equal(fee.amount.toFixed(2), "20.00");
  assert.equal(fee.inputs.balance, "1000.00");
  ok(await save(ctx, "OVERDUE_FEE", 1, definition("OVERDUE_FEE", '["min", "balance", "10.00"]')));
  ok(await change(ctx, "OVERDUE_FEE", 2, 1, "publish", 2));
  assert.equal((await previewFee(ctx, overdue)).code, "FEE_ALREADY_CHARGED");
  const request = { ...saleScope(ctx, overdue), feeId: fee.id, amount: "5.00", operationId: randomUUID() };
  const responses = await Promise.all([actions.payFormulaFeeAction(request), actions.payFormulaFeeAction(request)]);
  assert.equal(responses.map(ok).filter(({ applied }) => applied).length, 1);
  const rows = await db.transaction.findMany({ where: { businessId: ctx.businessId, saleId: overdue.id } });
  assert.deepEqual(rows.map(({ type, amount }) => [type, amount.toFixed(2)]).sort(), [
    ["ADJUSTMENT", "20.00"], ["RECEIPT", "5.00"], ["SALE", "1000.00"],
  ]);
  assert.equal((await applications(ctx, overdue))[0].paidAmount.toFixed(2), "5.00");
  assert.equal((await readSale(overdue.id)).balanceAmount.toFixed(2), "1000.00");
  assert.equal((await readSale(overdue.id)).paidAmount.toFixed(2), "0.00");
  assert.deepEqual(await db.issuedDocument.findUniqueOrThrow({ where: { id: issued.id } }), snapshot);
  const foreign = ctx.seed.businesses.b.id;
  session.setSession(ctx.seed.users["owner-b"].userId, foreign);
  assert.ok((await actions.previewFormulaFeeAction({ ...saleScope(ctx, overdue), businessId: foreign })).error);
  assert.ok((await actions.payFormulaFeeAction({ ...request, businessId: foreign, operationId: randomUUID() })).error);
});

test("an explicitly enabled overdue automation posts one fee across separate worker occurrences", async () => {
  const ctx = await fixture();
  const row = await sale(ctx);
  const ruleId = randomUUID();
  const scope = { businessId: ctx.businessId, ruleId, expectedVersion: 1 };
  ok(await automation.saveAutomationRuleAction({ ...scope, expectedVersion: 0, definition: {
    name: "Post overdue fee fixture", warehouseId: ctx.warehouseId, trigger: "invoice.overdue",
    daysOverdue: 1, schedule: { time: "09:00", weekdays: false }, delayMinutes: 0, actions: [{ kind: "lateFee" }],
  } }));
  assert.match((await automation.setAutomationEnabledAction({ ...scope, enabled: true })).error, /Publish an overdue fee/);
  await configure(ctx, "OVERDUE_FEE");
  ok(await automation.setAutomationEnabledAction({ ...scope, enabled: true }));
  const run = async (version) => {
    const current = await db.automationVersion.findUniqueOrThrow({ where: { ruleId_version: { ruleId, version } } });
    await db.automationVersion.update({ where: { id: current.id }, data: { nextRunAt: new Date(Date.now() - 1000) } });
    await Promise.all([automation.enqueueDueAutomations(db, new Date(), ctx.businessId), automation.enqueueDueAutomations(db, new Date(), ctx.businessId)]);
    while (await durable.runNextIntegrationJob(db, automation.automationHandlers, ctx.businessId)) { /* Drain this synthetic business only. */ }
    const job = await db.integrationJob.findFirstOrThrow({ where: { queueId: current.id, kind: "AUTOMATION_ACTION" } });
    return job.resultCode;
  };
  assert.equal(await run(1), "FEE_POSTED");
  ok(await automation.setAutomationEnabledAction({ ...scope, enabled: false }));
  ok(await automation.setAutomationEnabledAction({ ...scope, enabled: true }));
  assert.equal(await run(2), "FEE_ALREADY_CHARGED");
  const result = await applications(ctx, row);
  assert.equal(result.length, 1);
  assert.equal(result[0].source, "AUTOMATION");
  assert.equal(await db.transaction.count({ where: { saleId: row.id, type: "ADJUSTMENT" } }), 1);
});
