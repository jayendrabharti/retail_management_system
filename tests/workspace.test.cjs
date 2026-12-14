const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { registerHooks } = require("node:module");
const { fileURLToPath } = require("node:url");
const path = require("node:path");
const { before, after, test } = require("node:test");
const ts = require("typescript");
const { checkDatabaseUrls, openWorkspaceDatabase } = require("../scripts/workspace-services.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");

const root = path.resolve(__dirname, "..");
const fixture = require("./action-context.cjs");
const mocks = new Set(["@/supabase/server", "next/cache", "next/headers", "server-only"]);
// Use the real actions and Prisma client. Only Next request context and verified
// Supabase identity are supplied by the tests.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (mocks.has(specifier)) return nextResolve(path.join(__dirname, "action-context.cjs"), context);
    if (specifier.startsWith("@/")) return nextResolve(path.join(root, specifier.slice(2) + ".ts"), context);
    if (specifier === "./businesses") return nextResolve(specifier + ".ts", context);
    if (specifier === "./business-access") return nextResolve(specifier + ".ts", context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".ts")) {
      const file = fileURLToPath(url);
      if (file.startsWith(root + path.sep) && !file.includes("node_modules")) {
        const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
          },
        });
        return { format: "commonjs", source: outputText, shortCircuit: true };
      }
    }
    return nextLoad(url, context);
  },
});

let db, actionDb, fixtures, inventory, movements, stockOperation, warehouses, exportInventory, workflow;
before(async () => {
  db = await openWorkspaceDatabase();
  actionDb = require("../prisma/client.ts").default;
  fixtures = await seedWorkspaceFixtures(db, "test-" + randomUUID());
  inventory = require("../actions/inventory.ts");
  movements = require("../actions/stock-movements.ts");
  stockOperation = require("../lib/stock-operation.ts").applyPhysicalStockOperation;
  warehouses = require("../actions/warehouses.ts");
  exportInventory = require("../app/(main)/inventory/export/route.ts").GET;
  workflow = require("../actions/order-workflow.ts");
});

after(async () => {
  await Promise.all([db?.$disconnect(), actionDb?.$disconnect()]);
  hooks.deregister();
});

test("database verification rejects a destination before opening a connection", () => {
  const previous = process.env.DIRECT_URL;
  try {
    process.env.DIRECT_URL = "postgresql://someone:example@shared.invalid/production";
    assert.throws(checkDatabaseUrls, /must point to 127.0.0.1/);
  } finally {
    process.env.DIRECT_URL = previous;
  }
});

test("deployment mode rejects fixture shortcuts, insecure settings and the wrong worker database before work", () => {
  const { deployedEnvironment, assertWorkerIdentity } = require("../scripts/deployment.cjs");
  const { isolatedFixturesEnabled } = require("../lib/fixture-environment.ts");
  const config = {
    SEED_DEPLOYMENT_ENV: "staging",
    DATABASE_URL: "postgresql://worker:synthetic@db.stage.invalid/seed?sslmode=verify-full",
    DIRECT_URL: "postgresql://migrator:synthetic@db.stage.invalid/seed?sslmode=verify-full",
    NEXT_PUBLIC_SUPABASE_URL: "https://auth.stage.invalid",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "synthetic-test-value",
    SEED_APP_ORIGIN: "https://seed.stage.invalid",
    SEED_PORTAL_ORIGIN: "https://seed.stage.invalid",
    SEED_WORKER_DATABASE_NAME: "seed", SEED_WORKER_DATABASE_ROLE: "worker",
  };
  assert.equal(deployedEnvironment(config), "staging");
  assert.throws(() => deployedEnvironment({ ...config, SEED_EDI_TEST_ENABLED: "1" }), /disable/i);
  assert.throws(() => deployedEnvironment({ ...config, SEED_PORTAL_STRIPE_MODE: "live" }), /test account/);
  assert.throws(() => deployedEnvironment({ ...config, DATABASE_URL: config.DATABASE_URL.replace("verify-full", "disable") }), /verify-full/);
  assert.throws(() => deployedEnvironment({ ...config, DIRECT_URL: process.env.DIRECT_URL }), /remote PostgreSQL/);
  assert.equal(isolatedFixturesEnabled({ ...process.env, SEED_DEPLOYMENT_ENV: "staging" }), false);
  assert.doesNotThrow(() => assertWorkerIdentity(config, "staging", { name: "seed", role: "worker", mode: "staging" }));
  assert.throws(() => assertWorkerIdentity(config, "staging", { name: "seed", role: "worker", mode: "production" }), /does not match/);
  assert.throws(() => assertWorkerIdentity(config, "staging", { name: "seed", role: "owner", mode: "staging" }), /does not match/);
});

test("the web server verifies its database name and role as well as the deployment marker", async () => {
  const { verifyWebDatabase } = require("../scripts/deployment.cjs");
  const config = { DATABASE_URL: process.env.DATABASE_URL,
    SEED_WEB_DATABASE_NAME: "seed_enhancement", SEED_WEB_DATABASE_ROLE: "seed_workspace" };
  const denied = { message: "Deployment web server could not verify its database identity" };
  await assert.rejects(verifyWebDatabase("staging", config), denied);
  await assert.rejects(verifyWebDatabase("staging", { ...config, SEED_WEB_DATABASE_NAME: "" }), /expected web database/);

  const marked = new URL(config.DATABASE_URL);
  marked.searchParams.set("options", "-c seed.deployment=staging");
  const staged = { ...config, DATABASE_URL: marked.toString() };
  await assert.doesNotReject(verifyWebDatabase("staging", staged));
  await assert.rejects(verifyWebDatabase("staging", { ...staged, SEED_WEB_DATABASE_NAME: "wrong-database" }), denied);
  await assert.rejects(verifyWebDatabase("staging", { ...staged, SEED_WEB_DATABASE_ROLE: "wrong-role" }), denied);
});

test("dashboard totals are derived from sales and enforce warehouse and business scope", async () => {
  const { readDashboardSales } = require("../lib/dashboard-data.ts");
  const dashboardFixtures = await seedWorkspaceFixtures(db, "dashboard-" + randomUUID());
  const { a, b } = dashboardFixtures.businesses;
  const now = new Date("2026-12-04T13:00:00Z");
  const sold = new Date("2026-12-04T08:00:00Z");
  const owners = dashboardFixtures.users;
  const otherWarehouse = await db.warehouse.create({
    data: { businessId: a.id, name: "Dashboard restricted warehouse", code: "DASH-PRIVATE" },
  });
  const employee = await db.businessUser.findUniqueOrThrow({
    where: { businessId_userId: { businessId: a.id, userId: owners["employee-a"].id } },
  });
  await db.warehouseGrant.create({
    data: { businessId: a.id, warehouseId: "default:" + a.id, memberId: employee.id, canView: true },
  });
  const sale = {
    saleDate: sold, status: "CONFIRMED", businessId: a.id, partyId: a.customerId,
    subtotal: "20.25", totalAmount: "20.25", paidAmount: "5.10", balanceAmount: "15.15",
  };
  await db.sale.createMany({ data: [
    sale,
    { ...sale, warehouseId: otherWarehouse.id, totalAmount: 900, paidAmount: 0, balanceAmount: 900 },
    { ...sale, warehouseId: "default:" + a.id, status: "CANCELLED", totalAmount: 999 },
    { ...sale, businessId: b.id, partyId: b.customerId, totalAmount: 400, paidAmount: 0, balanceAmount: 400 },
  ] });

  await assert.rejects(readDashboardSales(db, { businessId: a.id }, now), /sign in/i);
  await assert.rejects(readDashboardSales(db, { userId: owners["owner-b"].userId, businessId: a.id }, now), /denied/i);
  const restricted = await readDashboardSales(db, { userId: owners["employee-a"].userId, businessId: a.id }, now);
  assert.deepEqual(restricted.summary, { sales: "20.25", paid: "5.10", balance: "15.15", count: 1 });
  assert.deepEqual(restricted.chart.at(-1), { date: "2026-12-04", sales: 20.25 });
  assert.equal(restricted.recent.some((row) => row.total === "900.00"), false);
  const owner = await readDashboardSales(db, { userId: owners["owner-a"].userId, businessId: a.id }, now);
  assert.deepEqual(owner.summary, { sales: "920.25", paid: "5.10", balance: "915.15", count: 2 });
  assert.equal(owner.recent.find((row) => row.total === "20.25").paymentStatus, "Part paid");
});

test("profile changes require active staff and validate the requested fields", async () => {
  const profile = require("../actions/auth.ts");
  const owner = fixtures.users["owner-a"];
  fixture.setSession(undefined, undefined);
  assert.match((await profile.requestProfileEmailChangeAction("profile@example.test")).errorMessage, /Sign in/);
  assert.match((await profile.updateUserAction({ full_name: "Fixture" })).errorMessage, /Sign in/);

  fixture.setSession(owner.userId, fixtures.businesses.a.id);
  assert.match((await profile.requestProfileEmailChangeAction("missing-address")).errorMessage, /valid email/);
  assert.match((await profile.updateUserAction({ full_name: " " })).errorMessage, /valid profile/);

  await db.user.update({ where: { id: owner.id }, data: { isActive: false } });
  try {
    assert.match((await profile.requestProfileEmailChangeAction("profile@example.test")).errorMessage, /active staff/);
  } finally {
    await db.user.update({ where: { id: owner.id }, data: { isActive: true } });
  }
});

test("legacy business and user operations enforce active membership and platform privileges", async () => {
  const businesses = require("../actions/businesses.ts");
  const users = require("../actions/users.ts");
  const owner = fixtures.users["owner-a"];
  const foreign = fixtures.users["owner-b"];
  const { a, b } = fixtures.businesses;

  fixture.setSession(undefined, a.id);
  assert.match((await users.getUserByIdAction(owner.id)).errorMessage, /Sign in/);

  fixture.setSession(owner.userId, a.id);
  assert.equal((await users.getUserByIdAction(owner.id)).data.id, owner.id);
  assert.match((await users.getUserByIdAction(foreign.id)).errorMessage, /denied/i);
  assert.match((await users.getUsersByBusinessAction(b.id)).errorMessage, /denied/i);
  assert.ok((await users.getUsersByBusinessAction(a.id)).data.some(({ id }) => id === owner.id));
  assert.match((await users.updatePremiumStatusAction(owner.id, true)).errorMessage, /denied/i);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).isPremium, false);
  const original = (await businesses.getBusinessAction()).data;
  assert.equal(original.id, a.id);

  await db.user.update({ where: { id: owner.id }, data: { isActive: false } });
  try {
    assert.match((await businesses.getBusinessAction()).errorMessage, /denied/i);
    await assert.rejects(businesses.setCurrentBusinessId({ id: a.id }), /denied/i);
    assert.match((await businesses.updateBusinessAction({ id: a.id, name: "Disabled owner edit" })).errorMessage, /denied/i);
    assert.equal((await db.business.findUniqueOrThrow({ where: { id: a.id } })).name, original.name);
  } finally {
    await db.user.update({ where: { id: owner.id }, data: { isActive: true } });
  }
});

test("concurrent first-business requests share one business, membership, and ledger", async () => {
  const { createBusinessAction, ensureInitialBusinessAction, getBusinessesAction } = require("../actions/businesses.ts");
  const authId = randomUUID();
  const profile = await db.user.create({ data: {
    userId: authId, phone: "+1" + String(Number.parseInt(authId.slice(0, 8), 16)).padStart(10, "0"),
    fullName: "First business fixture", role: "BUSINESS_OWNER",
  } });
  fixture.setSession(authId, undefined);
  const bootstrap = async () => {
    assert.deepEqual((await getBusinessesAction()).data, []);
    return ensureInitialBusinessAction;
  };
  const requests = await Promise.all([bootstrap(), bootstrap()]);
  const [first, second] = await Promise.all(requests.map((start) => start()));
  assert.equal(first.errorMessage, null);
  assert.equal(second.errorMessage, null);
  assert.equal(first.data.id, second.data.id);
  assert.equal(await db.business.count({ where: { ownerId: profile.id } }), 1);
  assert.equal(await db.businessUser.count({ where: { businessId: first.data.id, userId: profile.id } }), 1);
  assert.equal(await db.account.count({ where: { businessId: first.data.id } }), 8);
  assert.match((await createBusinessAction({ name: "  " })).errorMessage, /business name/);
  const manual = await createBusinessAction({ name: "Second business" });
  assert.equal(manual.errorMessage, null);
  assert.notEqual(manual.data.id, first.data.id);

  const staff = fixtures.users["employee-a"];
  fixture.setSession(staff.userId, undefined);
  assert.equal((await ensureInitialBusinessAction()).data.id, fixtures.businesses.a.id);
  assert.equal(await db.business.count({ where: { ownerId: staff.id } }), 0);
  fixture.setSession(randomUUID(), undefined);
  assert.match((await ensureInitialBusinessAction()).errorMessage, /denied/i);
});

test("inventory actions enforce session, active membership, role and product ownership", async () => {
  const { a, b } = fixtures.businesses;
  const owner = fixtures.users["owner-a"];
  const employee = fixtures.users["employee-a"];
  fixture.setSession(undefined, a.id);
  assert.match((await inventory.getInventoriesAction()).errorMessage, /Sign in/);

  fixture.setSession(owner.userId, b.id);
  assert.match((await inventory.getInventoriesAction()).errorMessage, /access denied/);

  fixture.setSession(employee.userId, a.id);
  const member = await db.businessUser.findUniqueOrThrow({ where: { businessId_userId: { businessId: a.id, userId: employee.id } } });
  await db.warehouseGrant.create({
    data: { businessId: a.id, warehouseId: "default:" + a.id, memberId: member.id, canView: true },
  });
  assert.deepEqual((await inventory.getInventoriesAction()).data.map((row) => row.productId), [a.productId]);
  assert.match((await movements.createStockMovementAction({ productId: a.productId, type: "IN", quantity: 1 })).errorMessage, /access denied/);
  await db.businessUser.update({
    where: { businessId_userId: { businessId: a.id, userId: employee.id } }, data: { isActive: false },
  });
  assert.match((await inventory.getInventoriesAction()).errorMessage, /access denied/);

  fixture.setSession(owner.userId, a.id);
  assert.match((await inventory.getInventoryByProductAction(b.productId)).errorMessage, /not found/i);
  assert.match(
    (await movements.createStockMovementAction({ productId: b.productId, type: "IN", quantity: 1 })).errorMessage,
    /Product not found in this business/,
  );
  assert.equal(await db.stockMovement.count({ where: { businessId: a.id } }), 0);
});

test("physical stock retries, conflicting IDs, rollback and competing withdrawals", async () => {
  const { a, b } = fixtures.businesses;
  const base = {
    businessId: a.id, productId: a.productId, actorId: a.ownerId,
    operationId: "receive-1", reference: "test-receipt", quantityDelta: 2,
  };
  const apply = (overrides = {}) => db.$transaction((tx) => stockOperation(tx, { ...base, ...overrides }));
  const receipts = await Promise.all([apply(), apply()]);
  assert.deepEqual(receipts.map((result) => result.applied).sort(), [false, true]);
  assert.equal(receipts[0].movement.id, receipts[1].movement.id);
  await assert.rejects(apply({ quantityDelta: 3 }), /different details/);
  await assert.rejects(apply({ operationId: "foreign", productId: b.productId }), /Tracked inventory not found/);
  await assert.rejects(apply({ operationId: "invalid", quantityDelta: 0 }), /nonzero whole quantity/);
  await assert.rejects(db.$transaction(async (tx) => {
    await stockOperation(tx, { ...base, operationId: "rollback" });
    throw new Error("Test rollback");
  }), /Test rollback/);

  const withdrawals = await Promise.allSettled([
    apply({ operationId: "out-1", quantityDelta: -7 }),
    apply({ operationId: "out-2", quantityDelta: -7 }),
  ]);
  assert.equal(withdrawals.filter((result) => result.status === "fulfilled").length, 1);
  assert.match(withdrawals.find((result) => result.status === "rejected").reason.message, /Insufficient available stock/);
  const row = await db.inventory.findFirstOrThrow({ where: { businessId: a.id } });
  assert.deepEqual([row.quantity, row.reservedQty, row.availableQty], [5, 2, 3]);
  assert.equal(await db.stockMovement.count({ where: { businessId: a.id } }), 2);
});

test("legacy actions preserve stock effects and money calculations", async () => {
  const { users, businesses } = await seedWorkspaceFixtures(db, "workspace-legacy-test");
  const { id: businessId, productId } = businesses.a;
  fixture.setSession(users["owner-a"].userId, businessId);
  const sales = require("../actions/sales.ts");
  const purchases = require("../actions/purchases.ts");
  const returns = require("../actions/returns.ts");
  const snapshot = async () => {
    const row = await db.inventory.findUniqueOrThrow({ where: { productId_warehouseId: { productId, warehouseId: "default:" + businessId } } });
    return [row.quantity, row.reservedQty, row.availableQty];
  };
  const [onHand, reserved, available] = await snapshot();
  function ok(result) {
    assert.equal(result.errorMessage, null);
    return result.data;
  }
  ok(await inventory.reserveStockAction(productId, 1));
  assert.deepEqual(await snapshot(), [onHand, reserved + 1, available - 1]);
  ok(await inventory.releaseReservedStockAction(productId, 1));
  assert.deepEqual(await snapshot(), [onHand, reserved, available]);

  const purchase = ok(await purchases.createPurchaseAction({
    items: [{ productId, quantity: 2, unitPrice: 50, discount: 10, taxRate: 5 }],
  }));
  assert.equal(purchase.totalAmount.toFixed(2), "94.50");
  assert.deepEqual(await snapshot(), [onHand + 2, reserved, available + 2]);
  ok(await purchases.cancelPurchaseAction(purchase.id));
  assert.match((await purchases.cancelPurchaseAction(purchase.id)).errorMessage, /already cancelled/);
  assert.deepEqual(await snapshot(), [onHand, reserved, available]);

  const sale = ok(await sales.createSaleAction({
    items: [{ productId, quantity: 2, unitPrice: 100, discount: 10, taxRate: 5 }],
  }));
  assert.equal(sale.totalAmount.toFixed(2), "189.00");
  assert.deepEqual(await snapshot(), [onHand - 2, reserved, available - 2]);
  const payment = ok(await sales.recordSalePaymentAction(sale.id, 50, "CASH"));
  assert.equal(payment.paidAmount.toFixed(2), "50.00");
  assert.equal(payment.balanceAmount.toFixed(2), "139.00");
  assert.deepEqual(await snapshot(), [onHand - 2, reserved, available - 2]);

  const returned = ok(await returns.createReturnAction({
    saleId: sale.id, reason: "Test return", items: [{ productId, quantity: 2, unitPrice: 100, totalPrice: 200 }],
  }));
  assert.equal(returned.totalAmount.toFixed(2), "200.00");
  assert.deepEqual(await snapshot(), [onHand - 2, reserved, available - 2]);
  ok(await returns.approveReturnAction(returned.id));
  assert((await returns.approveReturnAction(returned.id)).errorMessage);
  assert.deepEqual(await snapshot(), [onHand, reserved, available]);
  const legacyPurchaseLine = await db.purchaseItem.findFirstOrThrow({ where: { purchaseId: purchase.id } });
  const legacySaleLine = await db.saleItem.findFirstOrThrow({ where: { saleId: sale.id } });
  const warehouseId = "default:" + businessId;
  const forbiddenReceipt = await workflow.postReplenishmentReceiptAction({
    warehouseId, lineId: legacyPurchaseLine.id, quantity: 1, operationId: randomUUID(),
  });
  const forbiddenDispatch = await workflow.updateFulfillmentLineAction({
    warehouseId, lineId: legacySaleLine.id, change: "dispatch", quantity: 1, operationId: randomUUID(),
  });
  assert.match(forbiddenReceipt.error, /Historical purchases/);
  assert.match(forbiddenDispatch.error, /Historical sales/);
  const forbiddenPackage = await require("../actions/packing.ts").createWarehousePackageAction({
    warehouseId, orderId: sale.id, lines: [{ lineId: legacySaleLine.id, quantity: 1 }], operationId: randomUUID(),
  });
  assert.match(forbiddenPackage.error, /order or order line not found/i);
  assert.deepEqual(await snapshot(), [onHand, reserved, available]);
});

test("legacy orders retain their selected payment term when it is retired", async () => {
  const { users, businesses } = await seedWorkspaceFixtures(db, "payment-terms-" + randomUUID());
  const { id: businessId, productId } = businesses.a;
  fixture.setSession(users["owner-a"].userId, businessId);
  const terms = require("../actions/payment-terms.ts");
  const sales = require("../actions/sales.ts");
  const purchases = require("../actions/purchases.ts");
  const term = requireSuccess(await terms.createPaymentTermAction({ name: "Net 30", daysNet: 30 }));
  const items = [{ productId, quantity: 1, unitPrice: 20, taxRate: 0 }];
  const sale = requireSuccess(await sales.createSaleAction({ items }));
  const purchase = requireSuccess(await purchases.createPurchaseAction({ items }));

  requireSuccess(await sales.updateSaleAction({ id: sale.id, paymentTermId: term.id }));
  requireSuccess(await purchases.updatePurchaseAction({ id: purchase.id, paymentTermId: term.id }));
  const retired = requireSuccess(await terms.deletePaymentTermAction(term.id));
  assert.equal(retired.isActive, false);
  assert.equal((await db.sale.findUniqueOrThrow({ where: { id: sale.id } })).paymentTermId, term.id);
  assert.equal((await db.purchase.findUniqueOrThrow({ where: { id: purchase.id } })).paymentTermId, term.id);
});

test("concurrent manual journals preserve source records and exact debit and credit balances", async () => {
  const { users, businesses } = await seedWorkspaceFixtures(db, "manual-journal-" + randomUUID());
  const { id: businessId, customerId } = businesses.a;
  fixture.setSession(users["owner-a"].userId, businessId);
  const accounts = require("../actions/accounts.ts");
  const accounting = require("../actions/accounting.ts");
  const debit = await db.account.create({ data: { businessId, name: "Fixture Debit", accountType: "CASH" } });
  const credit = await db.account.create({ data: { businessId, name: "Fixture Credit", accountType: "REVENUE" } });
  const journal = {
    description: "Opening correction", type: "ADJUSTMENT",
    debitAccountId: debit.id, creditAccountId: credit.id, partyId: customerId,
  };
  const recorded = await Promise.all([
    accounts.createTransactionAction({ ...journal, amount: 8.14 }),
    accounting.createTransactionAction({ ...journal, amount: 3.07 }),
  ]);
  assert.deepEqual(recorded.map((entry) => requireSuccess(entry).partyId), [customerId, customerId]);
  assert.match((await accounts.createTransactionAction({ ...journal, amount: 1.001 })).errorMessage, /two decimal places/);
  const transactions = requireSuccess(await accounts.getTransactionsAction(debit.id));
  assert.deepEqual(transactions.map(({ amount }) => amount.toFixed(2)).sort(), ["3.07", "8.14"]);
  assert.deepEqual(requireSuccess(await accounting.getAccountBalanceAction(debit.id)), {
    balance: 11.21, debitTotal: 11.21, creditTotal: 0,
  });
  assert.deepEqual(requireSuccess(await accounting.getAccountBalanceAction(credit.id)), {
    balance: -11.21, debitTotal: 0, creditTotal: 11.21,
  });
});

function requireSuccess(result) {
  assert.equal(result.errorMessage, null);
  assert(result.data);
  return result.data;
}

test("legacy return approval creates warehouse stock only for valid tracked items", async () => {
  const { users, businesses } = await seedWorkspaceFixtures(db, "return-stock-" + randomUUID());
  const { id: businessId, productId } = businesses.a;
  const warehouseId = "default:" + businessId;
  const { categoryId } = await db.product.findUniqueOrThrow({ where: { id: productId } });
  const createProduct = (trackInventory) => db.product.create({ data: {
    businessId, categoryId, name: "Return stock fixture", sku: randomUUID(),
    costPrice: 10, sellingPrice: 20, taxRate: 0, discountRate: 0, trackInventory,
  } });
  const tracked = await createProduct(true);
  const untracked = await createProduct(false);
  fixture.setSession(users["owner-a"].userId, businessId);
  const { createReturnAction, approveReturnAction } = require("../actions/returns.ts");
  const item = (product, quantity) => ({ productId: product.id, quantity, unitPrice: 20, totalPrice: 40 });
  const input = { reason: "Synthetic return", items: [item(tracked, 2), item(untracked, 2)] };

  const created = await createReturnAction(input);
  assert.equal(created.errorMessage, null);
  const approved = await approveReturnAction(created.data.id);
  assert.equal(approved.errorMessage, null);
  const stock = await db.inventory.findUniqueOrThrow({
    where: { productId_warehouseId: { productId: tracked.id, warehouseId } },
  });
  assert.deepEqual([stock.quantity, stock.reservedQty, stock.availableQty], [2, 0, 2]);
  const movements = await db.stockMovement.findMany({
    where: { businessId, reference: `RETURN-${created.data.returnNumber}` },
    select: { warehouseId: true, productId: true, quantity: true, createdBy: true },
  });
  assert.deepEqual(movements, [{ warehouseId, productId: tracked.id, quantity: 2, createdBy: users["owner-a"].id }]);
  assert.equal(await db.inventory.count({ where: { businessId, productId: untracked.id } }), 0);

  assert.match((await createReturnAction({ ...input, items: [item(tracked, -1)] })).errorMessage, /quantity/i);
  const damaged = await db.return.create({ data: {
    businessId, reason: input.reason, status: "INITIATED", totalAmount: 40,
    items: { create: item(tracked, -1) },
  } });
  assert.match((await approveReturnAction(damaged.id)).errorMessage, /quantity/i);
  assert.equal((await db.return.findUniqueOrThrow({ where: { id: damaged.id } })).status, "INITIATED");
  assert.equal((await db.inventory.findUniqueOrThrow({ where: { id: stock.id } })).quantity, 2);
});

test("legacy payments serialize competing entries and post exact ledger balances", async () => {
  const { users, businesses } = await seedWorkspaceFixtures(db, "legacy-payments-" + randomUUID());
  const { id: businessId, productId, customerId, supplierId } = businesses.a;
  const sales = require("../actions/sales.ts");
  const purchases = require("../actions/purchases.ts");
  const quotations = require("../actions/quotations.ts");
  const lines = [{ productId, quantity: 1, unitPrice: 100, taxRate: 5 }];
  fixture.setSession(users["owner-a"].userId, businessId);
  const saleResult = await sales.createSaleAction({ items: lines, partyId: customerId });
  const purchaseResult = await purchases.createPurchaseAction({ items: lines, partyId: supplierId });
  assert.equal(saleResult.errorMessage, null);
  assert.equal(purchaseResult.errorMessage, null);
  const sale = saleResult.data;
  const purchase = purchaseResult.data;

  fixture.setSession(users["owner-b"].userId, businesses.b.id);
  const exemptLine = { ...lines[0], productId: businesses.b.productId, taxRate: 0 };
  const exemptSale = await sales.createSaleAction({ items: [exemptLine] });
  assert.equal(exemptSale.errorMessage, null);
  assert.equal(exemptSale.data.totalAmount.toFixed(2), "100.00");
  assert.equal((await db.saleItem.findFirstOrThrow({ where: { saleId: exemptSale.data.id } })).taxRate.toFixed(2), "0.00");
  const quotation = await quotations.createQuotationAction({ partyId: businesses.b.customerId,
    items: [exemptLine] });
  assert.equal(quotation.errorMessage, null);
  assert.equal(quotation.data.totalAmount.toFixed(2), "100.00");
  await db.quotation.update({ where: { id: quotation.data.id }, data: { status: "ACCEPTED" } });
  const converted = await quotations.convertQuotationToSaleAction(quotation.data.id);
  assert.equal(converted.errorMessage, null);
  assert.equal(converted.data.sale.totalAmount.toFixed(2), "100.00");
  assert.match(converted.data.sale.invoiceNumber, /^INV-/);
  assert.match(sale.invoiceNumber, /^INV-/);
  assert.notEqual(sale.invoiceNumber, converted.data.sale.invoiceNumber);
  await db.account.createMany({ data: [
    { businessId, name: "Cash", accountType: "CASH" },
    { businessId, name: "Accounts Receivable", accountType: "ACCOUNTS_RECEIVABLE" },
    { businessId, name: "Accounts Payable", accountType: "ACCOUNTS_PAYABLE" },
  ] });

  const employee = await db.businessUser.findUniqueOrThrow({ where: { businessId_userId: {
    businessId, userId: users["employee-a"].id,
  } } });
  await db.warehouseGrant.create({ data: {
    businessId, warehouseId: "default:" + businessId, memberId: employee.id, canView: true,
  } });
  fixture.setSession(users["employee-a"].userId, businessId);
  assert.match((await sales.recordSalePaymentAction(sale.id, 1, "CASH")).errorMessage, /administration/i);
  assert.match((await purchases.recordPurchasePaymentAction(purchase.id, 1, "CASH")).errorMessage, /administration/i);
  fixture.setSession(users["owner-b"].userId, businesses.b.id);
  assert.match((await sales.recordSalePaymentAction(sale.id, 1, "CASH")).errorMessage, /not found/i);
  assert.match((await purchases.recordPurchasePaymentAction(purchase.id, 1, "CASH")).errorMessage, /not found/i);

  fixture.setSession(users["owner-a"].userId, businessId);
  assert.match((await sales.recordSalePaymentAction(sale.id, 0.001, "CASH")).errorMessage, /two decimal/i);
  assert.match((await purchases.recordPurchasePaymentAction(purchase.id, 1, "INVALID")).errorMessage, /payment method/i);

  const receive = () => sales.recordSalePaymentAction(sale.id, 104.99, "CASH", "Till receipt");
  const pay = () => purchases.recordPurchasePaymentAction(purchase.id, 75.01, "CASH");
  for (const attempts of [await Promise.all([receive(), receive()]), await Promise.all([pay(), pay()])]) {
    assert.equal(attempts.filter(({ data }) => data).length, 1);
    assert.match(attempts.find(({ errorMessage }) => errorMessage).errorMessage, /exceed.*balance/i);
  }

  const partlyPaid = await db.sale.findUniqueOrThrow({ where: { id: sale.id } });
  assert.equal(partlyPaid.status, "PENDING");
  assert.equal(partlyPaid.balanceAmount.toFixed(2), "0.01");
  const settled = await sales.recordSalePaymentAction(sale.id, 0.01, "CASH");
  assert.equal(settled.data?.status, "COMPLETED");
  assert.equal(settled.data?.balanceAmount.toFixed(2), "0.00");
  const purchaseBalance = await db.purchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(purchaseBalance.paidAmount.toFixed(2), "75.01");
  assert.equal(purchaseBalance.balanceAmount.toFixed(2), "29.99");

  const rows = await db.transaction.findMany({ where: { businessId }, orderBy: { amount: "asc" } });
  assert.deepEqual(rows.map(({ type, amount, notes }) => [type, amount.toFixed(2), notes]), [
    ["RECEIPT", "0.01", null], ["PAYMENT", "75.01", null], ["RECEIPT", "104.99", "Till receipt"],
  ]);
  const accounts = await db.account.findMany({ where: { businessId }, orderBy: { name: "asc" } });
  assert.deepEqual(accounts.map(({ name, balance }) => [name, balance.toFixed(2)]), [
    ["Accounts Payable", "75.01"], ["Accounts Receivable", "-105.00"], ["Cash", "29.99"],
  ]);
  const cancelled = (await purchases.createPurchaseAction({ items: [{ ...lines[0], taxRate: 0 }] })).data;
  assert.equal(cancelled.totalAmount.toFixed(2), "100.00");
  assert.equal((await db.purchaseItem.findFirstOrThrow({ where: { purchaseId: cancelled.id } })).taxRate.toFixed(2), "0.00");
  assert.equal((await purchases.cancelPurchaseAction(cancelled.id)).errorMessage, null);
  assert.match((await purchases.recordPurchasePaymentAction(cancelled.id, 1, "CASH")).errorMessage, /cancelled/i);
  assert.equal(await db.transaction.count({ where: { businessId } }), 3);
});

function workflowSuccess(result) {
  assert.equal(result.error, null);
  return result.id;
}

async function workflowFixture(initial) {
  const { users, businesses } = await seedWorkspaceFixtures(db, "fulfillment-" + randomUUID());
  const { id: businessId, productId } = businesses.a;
  const warehouseId = "default:" + businessId;
  const location = { businessId, warehouseId, productId };
  const stockKey = { productId_warehouseId: { productId, warehouseId } };
  await db.inventory.update({ where: stockKey, data: { quantity: initial, reservedQty: 0, availableQty: initial } });
  fixture.setSession(users["owner-a"].userId, businessId);
  const stock = async () => {
    const value = await db.inventory.findUniqueOrThrow({ where: stockKey });
    return [value.quantity, value.reservedQty, value.availableQty, value.orderReservedQty];
  };
  const line = (orderId) => db.fulfillmentOrderLine.findFirstOrThrow({ where: { orderId, businessId } });
  return { users, businesses, location, stock, line };
}

test("5 physical and demand for 8 backorders 3; partial receipt, replay, cancellation and dispatch reconcile", async () => {
  const { location: { businessId, warehouseId, productId }, stock, line } = await workflowFixture(5);
  const confirm = { warehouseId, promisedOn: "2026-12-10", lines: [{ productId, quantity: 8 }], operationId: randomUUID() };
  const orderId = workflowSuccess(await workflow.confirmFulfillmentOrderAction(confirm));
  assert.equal((await workflow.confirmFulfillmentOrderAction(confirm)).applied, false);
  const first = await line(orderId);
  assert.deepEqual([first.ordered, first.allocated, first.fulfilled], [8, 5, 0]);
  assert.equal(first.ordered - first.allocated - first.fulfilled - first.cancelled, 3);
  assert.deepEqual(await stock(), [5, 5, 0, 5]);
  assert.match((await inventory.releaseReservedStockAction(productId, 1)).errorMessage, /unassigned reservations/);
  const secondOrder = workflowSuccess(await workflow.confirmFulfillmentOrderAction({
    ...confirm, lines: [{ productId, quantity: 3 }], operationId: randomUUID(),
  }));
  const view = (await workflow.getOrderWorkflowAction(warehouseId)).data;
  assert.equal(view.orders[0].promisedOn.toISOString().slice(0, 10), "2026-12-10");
  assert.equal(view.orders[0].payment, "UNBILLED");

  const replenishmentId = workflowSuccess(await workflow.createReplenishmentOrderAction({
    warehouseId, lines: [{ productId, quantity: 5 }], operationId: randomUUID(),
  }));
  assert.deepEqual(await stock(), [5, 5, 0, 5]);
  const replenishmentLine = await db.replenishmentOrderLine.findFirstOrThrow({ where: { orderId: replenishmentId } });
  const receipt = { warehouseId, lineId: replenishmentLine.id, quantity: 3, operationId: randomUUID() };
  const preview = (await workflow.previewOrderAllocationAction({ warehouseId, productId, incoming: 3 })).data;
  assert.deepEqual(preview.allocations.map(({ lineId, quantity }) => [lineId, quantity]), [[first.id, 3]]);
  assert.deepEqual(await stock(), [5, 5, 0, 5]);
  const replay = await Promise.all([workflow.postReplenishmentReceiptAction(receipt), workflow.postReplenishmentReceiptAction(receipt)]);
  replay.forEach(workflowSuccess);
  assert.deepEqual(replay.map((result) => result.applied).sort(), [false, true]);
  assert.deepEqual(await stock(), [8, 8, 0, 8]);
  assert.equal((await line(orderId)).allocated, 8);
  assert.equal((await line(secondOrder)).allocated, 0);
  assert.match((await workflow.postReplenishmentReceiptAction({ ...receipt, quantity: 2 })).error, /different request/);
  assert.match((await workflow.postReplenishmentReceiptAction({ ...receipt, quantity: 0, operationId: randomUUID() })).error, /positive/);

  const dispatch = { warehouseId, lineId: first.id, change: "dispatch", quantity: 2, operationId: randomUUID() };
  workflowSuccess(await workflow.updateFulfillmentLineAction(dispatch));
  assert.equal((await workflow.updateFulfillmentLineAction(dispatch)).applied, false);
  assert.deepEqual(await stock(), [6, 6, 0, 6]);
  const shipped = await line(orderId);
  assert.deepEqual([shipped.fulfilled, shipped.allocated, shipped.ordered - shipped.fulfilled - shipped.cancelled - shipped.allocated], [2, 6, 0]);
  workflowSuccess(await workflow.updateFulfillmentLineAction({ ...dispatch, change: "cancel", quantity: 3, operationId: randomUUID() }));
  assert.deepEqual(await stock(), [6, 6, 0, 6]);
  assert.equal((await line(orderId)).cancelled, 3);
  assert.equal((await line(secondOrder)).allocated, 3);

  const final = await Promise.all([1, 2].map(() => workflow.postReplenishmentReceiptAction({
    ...receipt, quantity: 2, operationId: randomUUID(),
  })));
  assert.equal(final.filter((row) => row.applied).length, 1);
  assert.match(final.find((row) => !row.applied).error, /exceeds/);
  assert.deepEqual(await stock(), [8, 6, 2, 6]);
  assert.equal(await db.warehouseWorkflowOperation.count({ where: { businessId, entityId: replenishmentId, kind: "receipt" } }), 2);

  const inStock = workflowSuccess(await workflow.confirmFulfillmentOrderAction({
    warehouseId, lines: [{ productId, quantity: 2 }], operationId: randomUUID(),
  }));
  const ready = await line(inStock);
  assert.deepEqual([ready.ordered, ready.allocated], [2, 2]);
  workflowSuccess(await workflow.updateFulfillmentLineAction({
    warehouseId, lineId: ready.id, change: "dispatch", quantity: 2, operationId: randomUUID(),
  }));
  assert.deepEqual([(await line(inStock)).fulfilled, (await line(inStock)).allocated], [2, 0]);
  assert.deepEqual(await stock(), [6, 6, 0, 6]);
});

test("concurrent orders, audited FIFO override, release, resume and tenant denial share the warehouse lock", async () => {
  const { users, businesses, location: { businessId, warehouseId, productId }, stock, line } = await workflowFixture(2);
  const confirmed = await Promise.all([1, 2].map(() => workflow.confirmFulfillmentOrderAction({
    warehouseId, lines: [{ productId, quantity: 4 }], operationId: randomUUID(),
  })));
  confirmed.forEach(workflowSuccess);
  const view = (await workflow.getOrderWorkflowAction(warehouseId)).data;
  const [old, next] = view.orders;
  assert.deepEqual([old.lines[0].allocated, next.lines[0].allocated], [2, 0]);
  assert.deepEqual(await stock(), [2, 2, 0, 2]);
  workflowSuccess(await workflow.updateFulfillmentLineAction({
    warehouseId, lineId: old.lines[0].id, change: "cancel", quantity: 1, operationId: randomUUID(),
  }));
  assert.equal((await line(old.id)).allocated, 2, "Cancellation consumes outstanding demand first");

  assert.equal((await warehouses.receiveWarehouseStockAction({ warehouseId, productId, quantity: 3, operationId: randomUUID() })).applied, true);
  const employee = users["employee-a"];
  const member = await db.businessUser.findUniqueOrThrow({ where: { businessId_userId: { businessId, userId: employee.id } } });
  await db.warehouseGrant.create({ data: { businessId, warehouseId, memberId: member.id, canView: true, canPack: true } });
  const override = {
    change: "override", warehouseId, lineId: next.lines[0].id, quantity: 2, reason: "Approved priority shipment", operationId: randomUUID(),
  };
  fixture.setSession(employee.userId, businessId);
  assert.match((await workflow.updateFulfillmentLineAction(override)).error, /administrator/);
  fixture.setSession(users["owner-a"].userId, businessId);
  workflowSuccess(await workflow.updateFulfillmentLineAction(override));
  const event = await db.orderAllocationEvent.findFirstOrThrow({ where: { operationId: override.operationId } });
  assert.deepEqual([event.kind, event.actorId, event.reason], ["OVERRIDE", users["owner-a"].id, override.reason]);
  assert.deepEqual(await stock(), [5, 4, 1, 4]);
  workflowSuccess(await workflow.updateFulfillmentLineAction({
    warehouseId, lineId: next.lines[0].id, change: "release", quantity: 1, operationId: randomUUID(),
  }));
  assert.deepEqual(await stock(), [5, 4, 1, 4]);
  assert.equal((await line(next.id)).onHold, true);
  assert.equal((await line(old.id)).allocated, 3);
  assert.equal((await workflow.previewOrderAllocationAction({ warehouseId, productId })).data.allocations.length, 0);
  workflowSuccess(await workflow.updateFulfillmentLineAction({
    warehouseId, lineId: next.lines[0].id, change: "resume", operationId: randomUUID(),
  }));
  assert.deepEqual(await stock(), [5, 5, 0, 5]);

  const customer = await db.party.create({ data: { businessId, type: "CUSTOMER", name: "Local fixture customer" } });
  const foreignCustomer = await db.party.create({
    data: { businessId: businesses.b.id, type: "CUSTOMER", name: "Other fixture customer" },
  });
  const withCustomer = {
    warehouseId, lines: [{ productId, quantity: 1 }], operationId: randomUUID(), customerId: customer.id,
  };
  assert.match((await workflow.confirmFulfillmentOrderAction({ ...withCustomer, customerId: foreignCustomer.id })).error, /not found in this business/);
  const privateOrder = workflowSuccess(await workflow.confirmFulfillmentOrderAction(withCustomer));
  assert.equal((await workflow.getOrderWorkflowAction(warehouseId)).data.orders.find((order) => order.id === privateOrder).customer.name, customer.name);
  fixture.setSession(employee.userId, businessId);
  assert.match((await workflow.confirmFulfillmentOrderAction(withCustomer)).error, /administrator/);
  assert.equal((await workflow.getOrderWorkflowAction(warehouseId)).data.orders.find((order) => order.id === privateOrder).customer, undefined);
  assert.match((await workflow.createReplenishmentOrderAction({
    warehouseId, lines: [{ productId, quantity: 1 }], operationId: randomUUID(),
  })).error, /access denied/);
  fixture.setSession(users["owner-a"].userId, businessId);

  const foreign = "default:" + businesses.b.id;
  assert.match((await workflow.confirmFulfillmentOrderAction({
    warehouseId: foreign, lines: [{ productId, quantity: 1 }], operationId: randomUUID(),
  })).error, /access denied/);
  assert.match((await workflow.confirmFulfillmentOrderAction({
    warehouseId, lines: [{ productId: businesses.b.productId, quantity: 1 }], operationId: randomUUID(),
  })).error, /not found in this business/);
  fixture.setSession(users["owner-b"].userId, businesses.b.id);
  assert.match((await workflow.updateFulfillmentLineAction({
    warehouseId: foreign, lineId: next.lines[0].id, change: "dispatch", quantity: 1, operationId: randomUUID(),
  })).error, /not found or access denied/);
  assert.match((await workflow.getOrderWorkflowAction(warehouseId)).error, /access denied/);
  assert.deepEqual(await stock(), [5, 5, 0, 5]);
});

test("warehouse grants scope views, exports, legacy paths and atomic transfers", async () => {
  const { users, businesses } = await seedWorkspaceFixtures(db, "warehouse-" + randomUUID());
  const { id: businessId, productId } = businesses.a;
  const otherWarehouse = "default:" + businesses.b.id;
  const a = "default:" + businessId;
  const owner = users["owner-a"];
  const employee = users["employee-a"];
  const reports = require("../actions/reports.ts");
  const products = require("../actions/products.ts");
  const member = await db.businessUser.findUniqueOrThrow({
    where: { businessId_userId: { businessId, userId: employee.id } },
  });
  const ok = (result) => assert.equal(result.error, null);
  const all = { canView: true, canReceive: true, canPack: true, canTransfer: true };
  const none = { canView: false, canReceive: false, canPack: false, canTransfer: false };
  const grant = (warehouseId, grant) => warehouses.setWarehouseGrantAction({ warehouseId, memberId: member.id, grant });
  fixture.setSession(owner.userId, businessId);
  ok(await warehouses.createWarehouseAction({ code: "B", name: "Second Warehouse" }));
  assert(await warehouses.createWarehouseAction({ code: "DEFAULT", name: "Invalid" }).then((result) => result.error));
  const b = (await db.warehouse.findUniqueOrThrow({ where: { businessId_code: { businessId, code: "B" } } })).id;
  const receipt = { warehouseId: b, productId, quantity: 2, operationId: randomUUID() };
  assert.equal((await warehouses.receiveWarehouseStockAction(receipt)).applied, true);
  assert.equal((await warehouses.receiveWarehouseStockAction(receipt)).applied, false);
  ok(await grant(a, all));
  assert((await grant(otherWarehouse, all)).error);

  const exportFor = (warehouse) => exportInventory(new Request(
    "http://127.0.0.1:3000/inventory/export?warehouse=" + encodeURIComponent(warehouse),
  ));
  const transfer = { fromWarehouseId: a, toWarehouseId: b, productId, quantity: 3, operationId: randomUUID() };
  fixture.setSession(employee.userId, businessId);
  assert.deepEqual((await warehouses.getWarehouseOptionsAction()).data.warehouses.map((row) => row.id), [a]);
  assert.deepEqual((await warehouses.getWarehouseInventoryAction({ search: "fixture" })).data.map((row) => row.warehouse.id), [a]);
  assert.equal((await warehouses.getWarehouseInventoryAction({ warehouseId: b })).status, 404);
  assert.equal((await exportFor(b)).status, 404);
  assert.equal((await reports.generateInventoryReportAction()).data.topValueProducts[0].quantity, 10);
  assert.deepEqual((await products.getProductAction(productId)).data.inventory.map((row) => row.warehouseId), [a]);
  assert.deepEqual((await movements.getStockMovementsByProductAction(productId)).data, []);
  assert((await inventory.transferStockAction(transfer)).error);
  assert((await warehouses.receiveWarehouseStockAction({ ...receipt, operationId: randomUUID() })).error);
  assert((await grant(b, all)).error);
  assert((await inventory.transferStockAction({ ...transfer, toWarehouseId: otherWarehouse })).error);

  fixture.setSession(owner.userId, businessId);
  ok(await grant(b, all));
  fixture.setSession(employee.userId, businessId);
  const outcomes = await Promise.all([inventory.transferStockAction(transfer), inventory.transferStockAction(transfer)]);
  outcomes.forEach(ok);
  assert.deepEqual(outcomes.map((result) => result.applied).sort(), [false, true]);
  assert((await inventory.transferStockAction({ ...transfer, quantity: 4 })).error);
  assert((await inventory.transferStockAction({ ...transfer, quantity: -1 })).error);
  assert((await inventory.transferStockAction({ ...transfer, quantity: 6, operationId: randomUUID() })).error);
  const rows = await db.inventory.findMany({ where: { businessId, productId } });
  const source = rows.find((row) => row.warehouseId === a);
  const destination = rows.find((row) => row.warehouseId === b);
  assert.deepEqual([source.quantity, source.reservedQty, source.availableQty], [7, 2, 5]);
  assert.equal(destination.quantity, 5);
  await db.inventory.update({ where: { id: destination.id }, data: { availableQty: 4 } });
  const badDestination = await inventory.transferStockAction({ ...transfer, quantity: 1, operationId: randomUUID() });
  assert.match(badDestination.error, /reconciliation/);
  assert.equal((await db.inventory.findUniqueOrThrow({ where: { id: source.id } })).quantity, 7);
  await db.inventory.update({ where: { id: destination.id }, data: { availableQty: 5 } });
  assert.equal(await db.stockMovement.count({ where: { businessId, reference: "Warehouse transfer" } }), 2);
  const csv = await exportFor(b);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("cache-control"), /private, no-store/);
  assert.match(await csv.text(), /"5","0","5"/);

  fixture.setSession(owner.userId, businessId);
  ok(await grant(b, none));
  ok(await grant(a, none));
  fixture.setSession(employee.userId, businessId);
  assert.equal((await exportFor(b)).status, 404);
  assert.equal((await exportFor(a)).status, 404);
  assert.deepEqual((await warehouses.getWarehouseOptionsAction()).data.warehouses, []);
  assert.deepEqual((await warehouses.getWarehouseInventoryAction({ search: "fixture" })).data, []);
  assert((await reports.generateInventoryReportAction()).errorMessage);
  assert((await inventory.transferStockAction(transfer)).error);
});

test("mixed orders isolate supplier shipments from stock and post each financial event once", async () => {
  const { users, businesses: { a, b } } = await seedWorkspaceFixtures(db, "dropship-" + randomUUID());
  const commercial = require("../actions/dropship.ts");
  const addresses = require("../actions/addresses.ts");
  const sales = require("../actions/sales.ts");
  const purchases = require("../actions/purchases.ts");
  const warehouseId = "default:" + a.id;
  const otherWarehouse = "default:" + b.id;
  const action = (extra) => ({ warehouseId, operationId: randomUUID(), ...extra });
  const confirm = action({
    customerId: a.customerId, addressId: a.addressId, lines: [
      { productId: a.productId, quantity: 2, mode: "WAREHOUSE", unitPrice: "100", taxRate: "0" },
      { productId: a.productId, quantity: 3, mode: "DROPSHIP", unitPrice: "100", taxRate: "0" },
    ],
  });
  const snapshot = async () => {
    const row = await db.inventory.findUniqueOrThrow({ where: { productId_warehouseId: { productId: a.productId, warehouseId } } });
    return [row.quantity, row.reservedQty, row.availableQty, row.orderReservedQty];
  };
  const assertDoc = async (table, id, expected) => {
    const row = await db[table].findUniqueOrThrow({ where: { id } });
    assert.deepEqual([row.totalAmount, row.paidAmount, row.balanceAmount].map((amount) => amount.toFixed(2)), expected);
  };
  const stockCount = () => db.stockMovement.count({ where: { businessId: a.id } });
  function ok(result) {
    assert.equal(result.error, null);
    assert.ok(result.id);
    return result;
  }
  function denied(result, message) {
    assert.equal(result.id, null);
    assert.match(result.error, message);
  }

  fixture.setSession(users["owner-a"].userId, a.id);
  denied(await commercial.createMixedSaleAction({ ...confirm, addressId: b.addressId }), /saved shipping address/);
  denied(await commercial.createMixedSaleAction({ ...confirm, customerId: b.customerId }), /Customer not found/);
  assert.equal((await addresses.getAddressByIdAction(b.addressId)).data, null);
  assert.match((await addresses.createAddressAction({
    partyId: b.customerId, addressType: "SHIPPING", line1: "Test", city: "Test", state: "Test", zipCode: "000000",
  })).errorMessage, /Party not found/);
  assert.deepEqual(await snapshot(), [10, 2, 8, 0]);

  const confirms = await Promise.all([commercial.createMixedSaleAction(confirm), commercial.createMixedSaleAction(confirm)]);
  confirms.forEach(ok);
  assert.deepEqual(confirms.map((result) => result.applied).sort(), [false, true]);
  const saleId = confirms[0].id;
  assert.equal(confirms[1].id, saleId);
  const saleItems = await db.saleItem.findMany({ where: { saleId } });
  const supplierLine = saleItems.find((line) => line.fulfillmentMode === "DROPSHIP");
  const stockLine = saleItems.find((line) => line.fulfillmentMode === "WAREHOUSE");
  assert.ok(stockLine.fulfillmentLineId);
  assert.equal(supplierLine.fulfillmentLineId, null);
  assert.equal(await stockCount(), 0);
  assert.deepEqual(await snapshot(), [10, 4, 6, 2]);
  await assertDoc("sale", saleId, ["500.00", "0.00", "500.00"]);

  const poRequest = action({ lineId: supplierLine.id, supplierId: a.supplierId, quantity: 3, unitCost: "60", taxRate: "0" });
  denied(await commercial.createDropshipPurchaseAction({ ...poRequest, supplierId: b.supplierId }), /Supplier not found/);
  denied(await commercial.createDropshipPurchaseAction({ ...poRequest, lineId: stockLine.id }), /Dropship sale line not found/);
  fixture.setSession(users["owner-b"].userId, b.id);
  denied(await commercial.createDropshipPurchaseAction({ ...poRequest, warehouseId: otherWarehouse, supplierId: b.supplierId }), /Dropship sale line not found/);
  assert.match((await commercial.getMixedCommercialViewAction(warehouseId)).error, /access denied/);
  const otherSale = ok(await commercial.createMixedSaleAction({
    ...confirm, warehouseId: otherWarehouse, customerId: b.customerId, addressId: b.addressId,
    lines: [{ ...confirm.lines[1], productId: b.productId }],
  }));
  assert.notEqual(otherSale.id, saleId);
  const invoices = await db.sale.findMany({ where: { id: { in: [saleId, otherSale.id] } }, select: { invoiceNumber: true } });
  assert.equal(new Set(invoices.map((row) => row.invoiceNumber)).size, 2);

  const employee = users["employee-a"];
  const member = await db.businessUser.findUniqueOrThrow({ where: { businessId_userId: { businessId: a.id, userId: employee.id } } });
  await db.warehouseGrant.create({ data: { businessId: a.id, warehouseId, memberId: member.id, canView: true, canReceive: true } });
  fixture.setSession(employee.userId, a.id);
  assert.equal((await addresses.getAddressByIdAction(a.addressId)).data, null);
  const staffView = (await commercial.getMixedCommercialViewAction(warehouseId)).data;
  assert.equal(staffView.canReceive, true);
  assert.equal(staffView.canCreate, false);
  assert.equal(staffView.sales[0].shipTo, undefined);
  assert.equal(staffView.sales[0].total, null);
  assert.deepEqual(staffView.customers, []);
  const purchaseId = ok(await commercial.createDropshipPurchaseAction(poRequest)).id;
  assert.equal(ok(await commercial.createDropshipPurchaseAction(poRequest)).applied, false);
  const supplierPO = await db.dropshipPurchaseLine.findFirstOrThrow({ where: { purchaseId } });
  assert.equal(supplierPO.saleItemId, supplierLine.id);
  await assertDoc("purchase", purchaseId, ["0.00", "0.00", "0.00"]);
  const staffPurchase = (await commercial.getMixedCommercialViewAction(warehouseId)).data.sales[0].items
    .find((line) => line.id === supplierLine.id).dropshipLines[0];
  assert.equal(staffPurchase.quotedTotal, "180.00");
  const update = (change, quantity, reference, extra) =>
    commercial.recordSupplierUpdateAction({ warehouseId, lineId: supplierPO.id, change, quantity, reference, ...extra });
  fixture.setSession(users["owner-b"].userId, b.id);
  denied(await update("confirm", 1, "WRONG-BUSINESS", { warehouseId: otherWarehouse }), /purchase line not found/);
  fixture.setSession(employee.userId, a.id);
  denied(await update("dispatch", 1, "not-confirmed", { carrier: "Fixture Carrier", tracking: "TRACK-Z" }), /exceeds confirmed/);
  ok(await update("confirm", 3, "CONFIRM-1"));
  assert.equal(ok(await update("confirm", 3, "confirm-1")).applied, false);
  denied(await update("confirm", 2, "CONFIRM-1"), /different request/);
  const shipments = await Promise.all([
    update("dispatch", 2, "DISPATCH-1", { carrier: "Fixture Carrier", tracking: "TRACK-1" }),
    update("dispatch", 2, "DISPATCH-1", { carrier: "Fixture Carrier", tracking: "TRACK-1" }),
  ]);
  shipments.forEach(ok);
  assert.deepEqual(shipments.map((result) => result.applied).sort(), [false, true]);
  const dispatchEvent = await db.warehouseWorkflowOperation.findFirstOrThrow({
    where: { entityId: supplierPO.id, kind: "supplier-update", payload: { contains: "DISPATCH-1" } },
  });
  // A stored dispatch from before tracking was normalized should still support retries.
  await db.warehouseWorkflowOperation.update({
    where: { businessId_operationId: { businessId: a.id, operationId: dispatchEvent.operationId } },
    data: { payload: JSON.stringify({ ...JSON.parse(dispatchEvent.payload), tracking: "track-1" }) },
  });
  assert.equal(ok(await update("dispatch", 2, "dispatch-1", { carrier: "Fixture Carrier", tracking: "Track-1" })).applied, false);
  denied(await update("dispatch", 2, "dispatch-1", { carrier: "Fixture Carrier", tracking: "TRACK-X" }), /different request/);
  await assertDoc("purchase", purchaseId, ["120.00", "0.00", "120.00"]);
  denied(await update("dispatch", 1, "DUP-TRACKING", { carrier: "Fixture Carrier", tracking: "track-1" }), /tracking number was already recorded/);
  const finalDispatches = await Promise.all(["DISPATCH-2", "DISPATCH-3"].map((reference) =>
    update("dispatch", 1, reference, { carrier: "Fixture Carrier", tracking: "TRACK-2" })));
  ok(finalDispatches.find((result) => result.applied));
  denied(finalDispatches.find((result) => !result.applied), /exceeds confirmed/);
  const [first, second] = await db.supplierShipment.findMany({ where: { dropshipLineId: supplierPO.id }, orderBy: { tracking: "asc" } });
  assert.equal(second.tracking, "TRACK-2");
  denied(await update("cancel", 1, "NO-CANCEL", { reason: "Already dispatched" }), /not dispatched/);
  ok(await update("deliver", 1, "DELIVERY-1", { shipmentId: first.id }));
  denied(await update("deliver", 2, "OVER-DELIVER", { shipmentId: first.id }), /exceeds the undelivered/);
  ok(await update("short", 1, "SHORT-1", { shipmentId: first.id, reason: "Only one unit in the parcel" }));
  assert.equal(ok(await update("short", 1, "SHORT-1", { shipmentId: first.id, reason: "Only one unit in the parcel" })).applied, false);
  await assertDoc("purchase", purchaseId, ["120.00", "0.00", "120.00"]);
  assert.deepEqual(await snapshot(), [10, 4, 6, 2]);
  assert.equal(await stockCount(), 0);
  assert.equal(await db.supplierShipment.count({ where: { dropshipLineId: supplierPO.id } }), 2);

  // A released unit can be assigned to a replacement PO and then cancelled with no payable.
  const competing = await Promise.all([1, 2].map(() => commercial.createDropshipPurchaseAction({
    ...poRequest, operationId: randomUUID(), quantity: 1,
  })));
  const replacement = ok(competing.find((result) => result.applied));
  denied(competing.find((result) => !result.applied), /exceeds the unassigned demand/);
  const replacementLine = await db.dropshipPurchaseLine.findFirstOrThrow({ where: { purchaseId: replacement.id } });
  ok(await update("cancel", 1, "CANCEL-REPLACEMENT", { lineId: replacementLine.id, reason: "Supplier cannot fulfill" }));
  assert.equal((await db.purchase.findUniqueOrThrow({ where: { id: replacement.id } })).status, "CANCELLED");
  await assertDoc("purchase", replacement.id, ["0.00", "0.00", "0.00"]);
  await db.warehouseGrant.updateMany({
    where: { memberId: member.id, warehouseId }, data: { canView: false, canReceive: false },
  });
  assert.match((await commercial.getMixedCommercialViewAction(warehouseId)).error, /access denied/);
  denied(await update("deliver", 1, "DELIVERY-1", { shipmentId: first.id }), /access denied/);

  fixture.setSession(users["owner-a"].userId, a.id);
  const cancellation = action({ lineId: supplierLine.id, quantity: 1, reason: "Customer accepted partial delivery" });
  ok(await commercial.cancelDropshipDemandAction(cancellation));
  assert.equal(ok(await commercial.cancelDropshipDemandAction(cancellation)).applied, false);
  denied(await commercial.cancelDropshipDemandAction({ ...cancellation, operationId: randomUUID() }), /Release the supplier commitment first/);
  await assertDoc("sale", saleId, ["400.00", "0.00", "400.00"]);
  const supplierPayment = action({ document: "purchase", documentId: purchaseId, amount: "120.00" });
  const payments = await Promise.all([commercial.recordCommercialPaymentAction(supplierPayment), commercial.recordCommercialPaymentAction(supplierPayment)]);
  payments.forEach(ok);
  assert.deepEqual(payments.map((result) => result.applied).sort(), [false, true]);
  denied(await commercial.recordCommercialPaymentAction({ ...supplierPayment, operationId: randomUUID(), amount: "0.01" }), /exceeds the outstanding/);
  await assertDoc("purchase", purchaseId, ["120.00", "120.00", "0.00"]);
  denied(await update("short", 1, "SHORT-PAID", { shipmentId: second.id, reason: "Supplier already paid" }), /arrange a supplier credit/);
  assert.equal((await db.supplierShipment.findUniqueOrThrow({ where: { id: second.id } })).shortQuantity, 0);
  assert.equal((await db.dropshipPurchaseLine.findUniqueOrThrow({ where: { id: supplierPO.id } })).dispatched, 2);
  assert.equal(await db.warehouseWorkflowOperation.count({ where: { entityId: supplierPO.id, payload: { contains: "SHORT-PAID" } } }), 0);
  ok(await update("deliver", 1, "DELIVERY-2", { shipmentId: second.id }));
  ok(await commercial.recordCommercialPaymentAction(action({ document: "sale", documentId: saleId, amount: "100" })));
  await assertDoc("sale", saleId, ["400.00", "100.00", "300.00"]);

  assert.match((await sales.cancelSaleAction(saleId)).errorMessage, /not found/i);
  assert.match((await purchases.cancelPurchaseAction(purchaseId)).errorMessage, /not found/i);
  assert.equal(await stockCount(), 0);
  const dispatch = action({ lineId: stockLine.fulfillmentLineId, change: "dispatch", quantity: 2 });
  ok(await workflow.updateFulfillmentLineAction(dispatch));
  assert.equal(ok(await workflow.updateFulfillmentLineAction(dispatch)).applied, false);
  assert.deepEqual(await snapshot(), [8, 2, 6, 0]);
  assert.equal(await stockCount(), 1);
  const ledger = await db.transaction.findMany({ where: { businessId: a.id }, orderBy: { id: "asc" } });
  assert.deepEqual(ledger.map((row) => row.type + ":" + row.amount.toFixed(2)).sort(),
    ["ADJUSTMENT:100.00", "ADJUSTMENT:60.00", "PAYMENT:120.00", "PURCHASE:120.00", "PURCHASE:60.00", "RECEIPT:100.00", "SALE:500.00"]);
  const view = (await commercial.getMixedCommercialViewAction(warehouseId)).data;
  assert.equal(view.sales[0].balance, "300.00");
  assert.equal(view.sales[0].items.find((line) => line.fulfillmentMode === "WAREHOUSE").fulfillmentLine.fulfilled, 2);
  assert.match(view.sales[0].shipTo, /1 Demo Lane/);
  assert.equal(view.events.filter((event) => event.change === "dispatch").length, 2);
});

test("warehouse packages split allocations, keep private slips, and ship and deliver exactly once", async () => {
  const { users, businesses: { a, b } } = await seedWorkspaceFixtures(db, "packing-" + randomUUID());
  const packing = require("../actions/packing.ts");
  const { GET } = require("../app/(main)/inventory/packing/[packageId]/slip/[revision]/route.ts");
  const warehouseId = "default:" + a.id;
  const request = (details = {}) => ({ warehouseId, operationId: randomUUID(), ...details });
  const packingAction = (packageId, change, details = {}) => request({ packageId, change, ...details });
  const slip = (packageId, revision = "1") => GET(new Request("http://127.0.0.1/slip"), { params: Promise.resolve({ packageId, revision }) });
  const stock = async () => {
    const row = await db.inventory.findUniqueOrThrow({ where: { productId_warehouseId: { productId: a.productId, warehouseId } } });
    return [row.quantity, row.reservedQty, row.availableQty, row.orderReservedQty];
  };
  const movementCount = () => db.stockMovement.count({ where: { businessId: a.id, warehouseId } });
  function ok(result) {
    assert.equal(result.error, null);
    assert.ok(result.id);
    return result;
  }
  function denied(result, pattern) {
    assert.equal(result.id, null);
    assert.match(result.error, pattern);
  }

  fixture.setSession(users["owner-b"].userId, b.id);
  const foreignOrder = ok(await workflow.confirmFulfillmentOrderAction({
    ...request(), warehouseId: "default:" + b.id, lines: [{ productId: b.productId, quantity: 1 }],
  })).id;
  const foreignLine = await db.fulfillmentOrderLine.findFirstOrThrow({ where: { orderId: foreignOrder } });
  const foreignWarehouseId = "default:" + b.id;
  const foreignPackage = ok(await packing.createWarehousePackageAction(request({
    warehouseId: foreignWarehouseId, orderId: foreignOrder, lines: [{ lineId: foreignLine.id, quantity: 1 }],
  }))).id;
  const foreignAction = (change, extra = {}) => packingAction(foreignPackage, change, { warehouseId: foreignWarehouseId, ...extra });
  ok(await packing.updateWarehousePackageAction(foreignAction("pack")));
  ok(await packing.updateWarehousePackageAction(foreignAction("ship", {
    carrier: "Other Carrier", tracking: "PACK-01", shippedOn: "2026-12-02",
  })));
  const foreignDelivery = foreignAction("deliver", { deliveredOn: "2026-12-03", lines: [{ lineId: foreignLine.id, quantity: 1 }] });
  ok(await packing.updateWarehousePackageAction(foreignDelivery));

  fixture.setSession(users["owner-a"].userId, a.id);
  const orderId = ok(await workflow.confirmFulfillmentOrderAction(request({
    customerId: a.customerId, lines: [{ productId: a.productId, quantity: 8 }],
  }))).id;
  const orderLine = await db.fulfillmentOrderLine.findFirstOrThrow({ where: { orderId } });
  const lineId = orderLine.id;
  const draft = (quantity, extra = {}) => request({ orderId, lines: [{ lineId, quantity }], ...extra });
  const initialMovements = await movementCount();
  assert.deepEqual(await stock(), [10, 10, 0, 8]);
  denied(await packing.createWarehousePackageAction(draft(9)), /exceeds the unclaimed allocation/);
  denied(await packing.createWarehousePackageAction(draft(0)), /positive whole quantity/);
  denied(await packing.createWarehousePackageAction(draft(1, { lines: [{ lineId: foreignLine.id, quantity: 1 }] })), /line not found/);
  const draftRequest = draft(5);
  const first = ok(await packing.createWarehousePackageAction(draftRequest)).id;
  assert.equal(ok(await packing.createWarehousePackageAction(draftRequest)).applied, false);
  const competing = ok(await packing.createWarehousePackageAction(draft(5))).id;
  assert.equal((await slip(first)).status, 404);
  const packed = await Promise.all([first, competing].map((id) => packing.updateWarehousePackageAction(packingAction(id, "pack"))));
  const five = ok(packed.find((result) => result.applied)).id;
  denied(packed.find((result) => !result.applied), /exceeds the unclaimed allocation/);
  const three = ok(await packing.createWarehousePackageAction(draft(3))).id;
  ok(await packing.updateWarehousePackageAction(packingAction(three, "pack")));
  assert.deepEqual(await stock(), [10, 10, 0, 8]);
  assert.equal(await movementCount(), initialMovements);
  const view = (await packing.getPackingViewAction({ warehouseId, orderId })).data;
  assert.equal(view.order.lines[0].claimed, 8);
  assert.equal((await packing.getPackingViewAction({ warehouseId, orderId, packageId: five })).data.order.id, orderId);
  assert.match((await packing.getPackingViewAction({ warehouseId, orderId, packageId: foreignPackage })).error, /access denied/);
  for (const change of ["release", "cancel", "dispatch"]) {
    denied(await workflow.updateFulfillmentLineAction(request({ lineId, change, quantity: 1 })), /allocated units are packed/);
  }

  const customer = await db.party.findUniqueOrThrow({ where: { id: a.customerId } });
  const product = await db.product.findUniqueOrThrow({ where: { id: a.productId } });
  const recordFive = await slip(five);
  assert.equal(recordFive.status, 200);
  assert.match(recordFive.headers.get("cache-control"), /private, no-store/);
  assert.match(recordFive.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.ok((await recordFive.text()).includes("Recipient " + customer.name));
  assert.match(await (await slip(three)).text(), /<td>3<\/td>/);
  ok(await packing.updateWarehousePackageAction(packingAction(three, "unpack")));
  assert.equal((await packing.getPackingViewAction({ warehouseId, orderId })).data.order.lines[0].claimed, 5);
  assert.match(await (await slip(three)).text(), /Historical slip/);
  await db.product.update({ where: { id: a.productId }, data: { name: "<New & renamed>" } });
  ok(await packing.updateWarehousePackageAction(packingAction(three, "pack")));
  const old = await (await slip(three)).text();
  assert.ok(old.includes(product.name));
  assert.match(old, /<td>3<\/td>/);
  assert.match(await (await slip(three, "2")).text(), /&lt;New &amp; renamed&gt;/);
  assert.match(await (await slip(five)).text(), /<td>5<\/td>/);
  await assert.rejects(db.warehousePackingSlip.update({
    where: { packageId_revision: { packageId: three, revision: 1 } }, data: { snapshot: {} },
  }), /Issued packing slips are immutable/);

  const employee = users["employee-a"];
  const member = await db.businessUser.findUniqueOrThrow({ where: { businessId_userId: { businessId: a.id, userId: employee.id } } });
  const otherWarehouse = await db.warehouse.create({ data: { businessId: a.id, name: "Restricted alternate pool", code: "ALT" } });
  fixture.setSession(employee.userId, a.id);
  assert.match((await packing.getPackingViewAction({ warehouseId, orderId })).error, /access denied/);
  assert.equal((await slip(five)).status, 404);
  await db.warehouseGrant.create({ data: { businessId: a.id, warehouseId: otherWarehouse.id, memberId: member.id, canView: true, canPack: true } });
  denied(await packing.updateWarehousePackageAction(packingAction(five, "unpack", { warehouseId: otherWarehouse.id })), /package not found/i);
  await db.warehouseGrant.create({ data: { businessId: a.id, warehouseId, memberId: member.id, canView: true } });
  const viewer = (await packing.getPackingViewAction({ warehouseId, orderId })).data;
  assert.equal(viewer.canPack, false);
  assert.equal(viewer.order.packages[0].slips, undefined);
  assert.equal((await slip(five)).status, 404);
  await db.warehouseGrant.updateMany({ where: { warehouseId, memberId: member.id }, data: { canPack: true } });
  const staff = await slip(five);
  assert.equal(staff.status, 200);
  assert.ok(!(await staff.text()).includes(customer.name));
  fixture.setSession(users["owner-b"].userId, b.id);
  assert.equal((await slip(five)).status, 404);
  denied(await packing.updateWarehousePackageAction(packingAction(five, "unpack", { warehouseId: "default:" + b.id })), /package not found/i);
  assert.match((await packing.getPackingViewAction({ warehouseId: "default:" + b.id, orderId })).error, /access denied/);

  fixture.setSession(users["owner-a"].userId, a.id);
  const ship = packingAction(five, "ship", { carrier: "Fixture Carrier", tracking: "PACK-01", shippedOn: "2026-12-02" });
  const dispatches = await Promise.all([packing.updateWarehousePackageAction(ship), packing.updateWarehousePackageAction(ship)]);
  dispatches.forEach(ok);
  assert.deepEqual(dispatches.map((result) => result.applied).sort(), [false, true]);
  denied(await packing.updateWarehousePackageAction({ ...ship, operationId: randomUUID() }), /only a packed package/i);
  denied(await packing.updateWarehousePackageAction({ ...ship, tracking: "CHANGED" }), /different request/);
  assert.deepEqual(await stock(), [5, 5, 0, 3]);
  const outbound = await db.stockMovement.findMany({ where: { businessId: a.id, warehouseId, reference: five } });
  assert.equal(outbound.length, 1);
  assert.equal(outbound[0].type, "OUT");
  assert.equal(Math.abs(outbound[0].quantity), 5);
  const lookup = (tracking, location = warehouseId) => packing.findPackagesByTrackingAction({ warehouseId: location, tracking });
  assert.deepEqual((await lookup(" PACK-01 ")).data.packages.map((item) => item.id), [five]);
  assert.deepEqual((await lookup("PACK-%")).data.packages, []);
  assert.match((await lookup(" ")).error, /enter a tracking number/i);
  assert.match((await lookup("PACK-01", foreignWarehouseId)).error, /access denied/i);
  fixture.setSession(employee.userId, a.id);
  await db.warehouseGrant.updateMany({ where: { warehouseId, memberId: member.id }, data: { canPack: false } });
  assert.deepEqual((await lookup("PACK-01")).data.packages.map((item) => item.id), [five]);
  fixture.setSession(users["owner-b"].userId, b.id);
  assert.deepEqual((await lookup("PACK-01", foreignWarehouseId)).data.packages.map((item) => item.id), [foreignPackage]);
  assert.match((await lookup("PACK-01")).error, /access denied/i);
  fixture.setSession(users["owner-a"].userId, a.id);
  const cancel = packingAction(three, "cancel", { reason: "Use different carton" });
  ok(await packing.updateWarehousePackageAction(cancel));
  assert.equal(ok(await packing.updateWarehousePackageAction(cancel)).applied, false);
  assert.deepEqual(await stock(), [5, 5, 0, 3]);
  assert.match(await (await slip(three, "2")).text(), /Historical slip/);
  assert.equal((await packing.getPackingViewAction({ warehouseId, orderId })).data.order.lines[0].claimed, 0);
  denied(await packing.updateWarehousePackageAction(packingAction(five, "cancel", { reason: "Carrier issue" })), /requires a shipment issue or return/);

  const deliver = (quantity, deliveredOn = "2026-12-03") => packingAction(five, "deliver", { deliveredOn, lines: [{ lineId, quantity }] });
  denied(await packing.updateWarehousePackageAction(deliver(1, "2026-12-01")), /before the shipping date/);
  denied(await packing.updateWarehousePackageAction(deliver(1, "2026-02-30")), /valid date/);
  denied(await packing.updateWarehousePackageAction(deliver(6)), /exceeds the units pending/);
  const partial = deliver(2);
  ok(await packing.updateWarehousePackageAction(partial));
  assert.equal(ok(await packing.updateWarehousePackageAction(partial)).applied, false);
  let parcel = await db.warehousePackage.findUniqueOrThrow({ where: { id: five }, include: { items: true } });
  assert.equal(parcel.status, "SHIPPED");
  assert.equal(parcel.items[0].delivered, 2);
  const deliveries = [deliver(3, "2026-12-04"), deliver(3, "2026-12-04")];
  const last = await Promise.all(deliveries.map((entry) => packing.updateWarehousePackageAction(entry)));
  const deliveredIndex = last.findIndex((result) => result.applied);
  ok(last[deliveredIndex]);
  const lastDelivery = deliveries[deliveredIndex];
  denied(last.find((result) => !result.applied), /only an open shipment/i);
  const correctDelivery = (deliveryOperationId) => packingAction(five, "correct-delivery", {
    deliveryOperationId, reason: "Delivery was entered against the wrong carton",
  });
  denied(await packing.updateWarehousePackageAction(correctDelivery(foreignDelivery.operationId)), /not found for this package/i);
  fixture.setSession(employee.userId, a.id);
  denied(await packing.updateWarehousePackageAction(correctDelivery(lastDelivery.operationId)), /access denied/i);
  fixture.setSession(users["owner-a"].userId, a.id);
  const deliveryCorrections = [correctDelivery(lastDelivery.operationId), correctDelivery(lastDelivery.operationId)];
  const reversals = await Promise.all(deliveryCorrections.map((entry) => packing.updateWarehousePackageAction(entry)));
  const appliedCorrection = reversals.findIndex((result) => result.applied);
  ok(reversals[appliedCorrection]);
  denied(reversals[1 - appliedCorrection], /already corrected/i);
  assert.equal(ok(await packing.updateWarehousePackageAction(deliveryCorrections[appliedCorrection])).applied, false);
  parcel = await db.warehousePackage.findUniqueOrThrow({ where: { id: five }, include: { items: true, shipment: true } });
  assert.equal(parcel.status, "SHIPPED");
  assert.equal(parcel.items[0].delivered, 2);
  assert.equal(parcel.shipment.lastDeliveryOn.toISOString().slice(0, 10), "2026-12-03");
  assert.deepEqual(await stock(), [5, 5, 0, 3]);
  ok(await packing.updateWarehousePackageAction(correctDelivery(partial.operationId)));
  parcel = await db.warehousePackage.findUniqueOrThrow({ where: { id: five }, include: { items: true, shipment: true } });
  assert.equal(parcel.items[0].delivered, 0);
  assert.equal(parcel.shipment.lastDeliveryOn, null);
  ok(await packing.updateWarehousePackageAction(deliver(5, "2026-12-04")));
  const correction = packingAction(five, "issue", {
    reason: "Correct a tracking transcription", correction: { carrier: "Fixture Carrier", tracking: "PACK-01-CORRECTED" },
  });
  ok(await packing.updateWarehousePackageAction(correction));
  assert.equal(ok(await packing.updateWarehousePackageAction(correction)).applied, false);
  parcel = await db.warehousePackage.findUniqueOrThrow({ where: { id: five }, include: { items: true, shipment: true } });
  assert.equal(parcel.status, "DELIVERED");
  assert.equal(parcel.items[0].delivered, 5);
  assert.equal(parcel.shipment.tracking, "PACK-01-CORRECTED");
  assert.deepEqual((await lookup("PACK-01")).data.packages, []);
  assert.deepEqual((await lookup("PACK-01-CORRECTED")).data.packages.map((item) => item.id), [five]);
  const history = (await packing.getPackingViewAction({ warehouseId, orderId })).data.events;
  assert.equal(history.filter((event) => event.kind === "package-issue").length, 1);
  assert.equal(history.filter((event) => event.kind === "package-deliver").length, 3);
  assert.equal(history.filter((event) => event.kind === "package-correct-delivery").length, 2);
  assert.equal(history.find((event) => event.kind === "package-ship").change.tracking, "PACK-01");
  assert.equal(await movementCount(), initialMovements + 1);
  assert.equal(await db.transaction.count({ where: { businessId: a.id } }), 0);
  fixture.setSession(users["employee-a"].userId, a.id);
  await db.warehouseGrant.updateMany({ where: { warehouseId, memberId: member.id }, data: { canView: false, canPack: false } });
  assert.equal((await slip(five)).status, 404);
  assert.match((await lookup("PACK-01-CORRECTED")).error, /access denied/i);
  denied(await packing.updateWarehousePackageAction(ship), /access denied/);
});

test("document templates and issued copies are scoped, immutable, and separate from stock and money", async () => {
  const { users, businesses: { a, b } } = await seedWorkspaceFixtures(db, "docs-" + randomUUID());
  const documents = require("../actions/documents.ts");
  const { gallerySettings } = require("../lib/document-layout.ts");
  const commercial = require("../actions/dropship.ts");
  const packing = require("../actions/packing.ts");
  const quotations = require("../actions/quotations.ts");
  const returns = require("../actions/returns.ts");
  const { GET: download } = require("../app/(main)/bills/documents/[documentId]/route.ts");
  const { GET: slip } = require("../app/(main)/inventory/packing/[packageId]/slip/[revision]/route.ts");
  const warehouseId = "default:" + a.id;
  const request = (extra) => ({ warehouseId, operationId: randomUUID(), ...extra });
  const invoice = (id, suffix = "") => download(new Request("http://127.0.0.1/document" + suffix),
    { params: Promise.resolve({ documentId: id }) });
  const packageSlip = (id, revision = "1") => slip(new Request("http://127.0.0.1/slip"),
    { params: Promise.resolve({ packageId: id, revision }) });
  function data(result) { assert.equal(result.error, null); return result.data; }
  const source = (kind, sourceType, sourceId) => ({ kind, warehouseId, sourceType, sourceId });
  const makeIssue = async (params, template, extra = {}) => ({ ...params, operationId: randomUUID(),
    sourceVersion: data(await documents.getDocumentSourceAction(params)).sourceVersion,
    templateId: template?.id ?? null, templateVersion: template?.version ?? 1, ...extra });
  const ledger = async () => ({ saleCount: await db.sale.count({ where: { businessId: a.id } }),
    balances: await db.account.findMany({ where: { businessId: a.id }, select: { id: true, balance: true }, orderBy: { id: "asc" } }),
    transactions: await db.transaction.count({ where: { businessId: a.id } }), stockMovements: await db.stockMovement.count({ where: { businessId: a.id } }) });

  fixture.setSession(users["owner-a"].userId, a.id);
  const saleId = workflowSuccess(await commercial.createMixedSaleAction(request({ customerId: a.customerId, addressId: a.addressId, lines: [
    { productId: a.productId, mode: "WAREHOUSE", quantity: 4, unitPrice: "250", discount: "10", taxRate: "5" },
    { productId: a.productId, mode: "DROPSHIP", quantity: 1, unitPrice: "40", discount: "0", taxRate: "0" },
  ] })));
  const sale = await db.sale.findUniqueOrThrow({ where: { id: saleId }, include: { items: true } });
  const dropship = sale.items.find((row) => row.fulfillmentMode === "DROPSHIP");
  const purchaseId = workflowSuccess(await commercial.createDropshipPurchaseAction(request({ lineId: dropship.id,
    supplierId: a.supplierId, unitCost: "40", quantity: 1, discount: "10", taxRate: "5" })));
  const replenishmentId = workflowSuccess(await workflow.createReplenishmentOrderAction(request({ supplierId: a.supplierId,
    lines: [{ productId: a.productId, quantity: 4 }] })));
  const quotation = await quotations.createQuotationAction({ partyId: a.customerId,
    items: [{ productId: a.productId, quantity: 1, unitPrice: 0.05, discount: 10 }] });
  assert.equal(quotation.errorMessage, null);
  const quotationPreview = data(await documents.getDocumentSourceAction(source("QUOTATION", "QUOTATION", quotation.data.id)));
  assert.deepEqual(quotationPreview.document.totals.slice(-2), [{ label: "Rounding adjustment", amount: "0.01" }, { label: "Total", amount: "0.05" }]);
  const returned = await returns.createReturnAction({ reason: "Synthetic returned item", items: [{ productId: a.productId, quantity: 1, unitPrice: 20, totalPrice: 20 }] });
  assert.equal(returned.errorMessage, null);
  const returnSource = source("SALES_RETURN", "RETURN", returned.data.id);
  assert.match((await documents.issueDocumentAction(await makeIssue(returnSource))).error, /current state/);
  assert.equal((await returns.approveReturnAction(returned.data.id)).errorMessage, null);

  const invoiceSource = source("INVOICE", "SALE", saleId);
  const invoiceTemplateId = randomUUID();
  const branded = { ...gallerySettings("INVOICE", "modern"), brandName: "South & Co.", notes: "<img src=bad onerror=alert(1)>",
    columns: ["quantity", "item", "unitPrice", "tax", "discount"] };
  const draft = { kind: "INVOICE", id: invoiceTemplateId, name: "Customer invoice", settings: branded };
  assert.match((await documents.saveDocumentTemplateAction({ ...draft, settings: { ...branded, accent: "url(oops)" } })).error, /hex color/);
  assert.match((await documents.saveDocumentTemplateAction({ ...draft, settings: { ...branded, columns: ["item", "item"] } })).error, /required/);
  const template = data(await documents.saveDocumentTemplateAction(draft));
  assert.equal(data(await documents.saveDocumentTemplateAction(draft)).version, 1);
  data(await documents.setDocumentDefaultAction({ kind: "INVOICE", templateId: template.id }));
  assert.equal(data(await documents.getDocumentSetupAction("INVOICE")).defaultTemplate.id, template.id);
  const sourcePreview = data(await documents.getDocumentSourceAction(invoiceSource));
  assert.equal(sourcePreview.document.currency, "INR");
  assert.deepEqual(sourcePreview.document.totals.slice(0, 4).map((row) => row.amount), ["1040.00", "100.00", "45.00", "985.00"]);
  const beforeIssue = await ledger();
  const command = await makeIssue(invoiceSource, template);
  const issued = (await Promise.all([documents.issueDocumentAction(command), documents.issueDocumentAction(command),
    documents.issueDocumentAction({ ...command, operationId: randomUUID() })])).map(data);
  assert.deepEqual(issued.map((row) => row.applied).sort(), [false, false, true]);
  assert.equal(new Set(issued.map((row) => row.id)).size, 1);
  const documentId = issued[0].id;
  const firstResponse = await invoice(documentId);
  assert.match(firstResponse.headers.get("cache-control"), /private, no-store/);
  const first = await firstResponse.text();
  assert.match(first, /DOC-INV-000001/);
  assert.match(first, /South &amp; Co\./);
  assert.match(first, /&lt;img src=bad onerror=alert\(1\)&gt;/);
  assert.match(first, /<th scope="col">Quantity<\/th><th scope="col">Item<\/th>/);
  assert.match(first, /INR 985\.00/);
  assert.deepEqual(await ledger(), beforeIssue);

  await db.party.update({ where: { id: a.customerId }, data: { name: "Customer renamed" } });
  await db.product.update({ where: { id: a.productId }, data: { name: "Product renamed", sellingPrice: 999 } });
  const changes = { ...draft, version: template.version, settings: { ...branded, brandName: "New Brand" } };
  const updated = data(await documents.saveDocumentTemplateAction(changes));
  assert.equal(updated.version, 2);
  assert.match((await documents.saveDocumentTemplateAction({ ...changes, name: "Overwritten" })).error, /changed/);
  const unchanged = await (await invoice(documentId)).text();
  assert.equal(unchanged.replace(/nonce="[^"]+"/g, "nonce"), first.replace(/nonce="[^"]+"/g, "nonce"));
  await assert.rejects(db.issuedDocument.update({ where: { id: documentId }, data: { snapshot: {} } }), /immutable/);
  assert.match((await documents.issueDocumentAction({ ...command, operationId: randomUUID(), replacesId: documentId, reason: "Correct name" })).error, /source changed/);
  const replacement = await makeIssue(invoiceSource, updated, { replacesId: documentId, reason: "Correct customer name" });
  const replacementRequests = [replacement, { ...replacement, operationId: randomUUID() }];
  const competing = await Promise.all(replacementRequests.map((input) => documents.issueDocumentAction(input)));
  const accepted = competing.findIndex((row) => row.data);
  const replacementId = data(competing[accepted]).id;
  assert.match(competing.find((row) => row.error).error, /already has a replacement/);
  assert.equal(data(await documents.issueDocumentAction(replacementRequests[accepted])).applied, false);
  assert.match(await (await invoice(replacementId)).text(), /Customer renamed/);
  assert.match(await (await invoice(replacementId)).text(), /Replaces DOC-INV-000001/);
  assert.match(await (await invoice(documentId)).text(), /Superseded by DOC-INV-000002/);
  assert.deepEqual(await ledger(), beforeIssue);

  const fulfillmentLine = await db.fulfillmentOrderLine.findUniqueOrThrow({ where: { id: sale.items.find((row) => row.fulfillmentLineId).fulfillmentLineId } });
  const otherSources = [source("SALES_ORDER", "SALE", saleId), source("SALES_ORDER", "FULFILLMENT_ORDER", fulfillmentLine.orderId),
    source("PURCHASE_ORDER", "PURCHASE", purchaseId), source("PURCHASE_ORDER", "REPLENISHMENT_ORDER", replenishmentId),
    source("QUOTATION", "QUOTATION", quotation.data.id), returnSource];
  for (const source of otherSources) {
    const issued = data(await documents.issueDocumentAction(await makeIssue(source)));
    assert.equal((await invoice(issued.id)).status, 200);
  }
  const purchasePreview = data(await documents.getDocumentSourceAction(otherSources[2]));
  assert.deepEqual(purchasePreview.document.totals.map((row) => row.amount), ["40.00", "4.00", "1.80", "37.80"]);
  assert.ok(data(await documents.getDocumentSourcesAction({ kind: "QUOTATION", warehouseId })).sources.some((row) => row.id === quotation.data.id));
  assert.deepEqual(await ledger(), beforeIssue);

  const packDraft = { id: randomUUID(), name: "Packing template", kind: "PACKING_SLIP",
    settings: { ...gallerySettings("PACKING_SLIP", "compact"), tagline: "Handle with care" } };
  const packTemplate = data(await documents.saveDocumentTemplateAction(packDraft));
  data(await documents.setDocumentDefaultAction({ kind: "PACKING_SLIP", templateId: packTemplate.id }));
  const packageId = workflowSuccess(await packing.createWarehousePackageAction(request({ orderId: fulfillmentLine.orderId,
    lines: [{ lineId: fulfillmentLine.id, quantity: 1 }] })));
  assert.match(await (await packageSlip(packageId, "preview")).text(), /Preview · Pack this package/);
  workflowSuccess(await packing.updateWarehousePackageAction(request({ packageId, change: "pack" })));
  data(await documents.saveDocumentTemplateAction({ ...packDraft, version: 1, settings: { ...packDraft.settings, tagline: "New handling advice" } }));
  assert.match(await (await packageSlip(packageId)).text(), /Handle with care/);
  assert.doesNotMatch(await (await packageSlip(packageId)).text(), /New handling advice/);

  fixture.setSession(users["owner-b"].userId, b.id);
  assert.equal((await invoice(documentId, "?download=pdf")).status, 404);
  assert.equal((await packageSlip(packageId)).status, 404);
  assert.match((await documents.getDocumentSourceAction(invoiceSource)).error, /access denied/);
  assert.match((await documents.setDocumentDefaultAction({ kind: "INVOICE", templateId: template.id })).error, /not found/);
  fixture.setSession(users["employee-a"].userId, a.id);
  assert.equal((await invoice(documentId)).status, 404);
  assert.match((await documents.getDocumentSetupAction("PACKING_SLIP")).error, /administration/);
});

test("reporting tags cover source records, preserve history and count authorized multi-value transactions once", async () => {
  const { users, businesses: { a, b } } = await seedWorkspaceFixtures(db, "report-tags-" + randomUUID());
  const tags = require("../actions/reporting-tags.ts");
  const commercial = require("../actions/dropship.ts");
  const documents = require("../actions/documents.ts");
  const returns = require("../actions/returns.ts");
  const { GET: csv } = require("../app/(main)/analytics/export/route.ts");
  const { tagReportQuery } = require("../lib/reporting-tags.ts");
  const main = `default:${a.id}`;
  const foreign = `default:${b.id}`;
  const owner = () => fixture.setSession(users["owner-a"].userId, a.id);
  const request = (extra) => ({ operationId: randomUUID(), ...extra });
  function data(result) { assert.equal(result.error, null); return result.data; }
  async function category(name, multiple, targets) {
    const input = { id: randomUUID(), name, multiple, targets };
    assert.equal(data(await tags.createReportingTagCategoryAction(input)).applied, true);
    assert.equal(data(await tags.createReportingTagCategoryAction(input)).applied, false);
    return input;
  }
  async function value(categoryId, name) {
    const input = { id: randomUUID(), categoryId, name };
    assert.equal(data(await tags.saveReportingTagValueAction(input)).applied, true);
    return input;
  }
  const save = (target, recordId, valueIds, version = 0) => tags.saveReportingTagRecordAction(request({ target, recordId, valueIds, version }));
  const report = async (input) => data(await tags.getTaggedReportAction({ target: "SALE", ...input }));
  const exportReport = (input, grouped = false) => csv(new Request("http://127.0.0.1/analytics/export?" + tagReportQuery({ target: "SALE", ...input }) + (grouped ? "&format=groups" : "")));
  const saleInput = (business, warehouseId, unitPrice, tagValueIds) => request({ warehouseId, customerId: business.customerId, tagValueIds,
    lines: [{ mode: "WAREHOUSE", productId: business.productId, unitPrice, quantity: 1, discount: "0", taxRate: "0" }] });

  fixture.setSession(users["owner-b"].userId, b.id);
  const foreignCategory = await category("Region", true, ["SALE", "CUSTOMER"]);
  const foreignValue = await value(foreignCategory.id, "Foreign region");
  const foreignSale = workflowSuccess(await commercial.createMixedSaleAction(saleInput(b, foreign, "777")));
  owner();
  const region = await category("Region", true, ["CUSTOMER", "VENDOR", "ITEM", "SALE", "PURCHASE", "FULFILLMENT_ORDER", "REPLENISHMENT_ORDER", "INVOICE", "CREDIT"]);
  const department = await category("Department", false, ["SALE", "INVOICE"]);
  const north = await value(region.id, "North");
  const south = await value(region.id, "South");
  const retail = await value(department.id, "Retail");
  const wholesale = await value(department.id, "Wholesale");
  assert.match((await tags.createReportingTagCategoryAction({ ...region, id: randomUUID(), name: "region" })).error, /name already exists/);
  data(await tags.editReportingTagCategoryAction({ id: department.id, version: 1, name: "Department", required: true }));

  data(await save("CUSTOMER", a.customerId, [north.id]));
  data(await save("VENDOR", a.supplierId, [south.id]));
  data(await save("ITEM", a.productId, [north.id, south.id]));
  assert.deepEqual((await report({ target: "CUSTOMER", valueIds: [north.id], groupBy: [region.id] })).rows.map((row) => row.id), [a.customerId]);
  assert.match((await save("VENDOR", a.customerId, [south.id])).error, /record not found/i);
  assert.match((await save("CUSTOMER", a.customerId, [foreignValue.id], 1)).error, /outside this business/);
  const originalExpense = await db.expense.create({ data: { businessId: a.id, amount: 17,
    category: "Fixtures", description: "Existing free-text expense classification", tags: ["legacy-import", "rent"],
    businessUserId: (await db.businessUser.findFirstOrThrow({ where: { businessId: a.id, userId: a.ownerId } })).id } });

  const hidden = await db.warehouse.create({ data: { businessId: a.id, code: "HIDDEN-TAG", name: "Restricted tags warehouse" } });
  assert.equal((await warehouses.receiveWarehouseStockAction(request({ warehouseId: hidden.id, productId: a.productId, quantity: 4 }))).applied, true);
  const bad = await commercial.createMixedSaleAction(saleInput(a, main, "43", [north.id]));
  assert.match(bad.error, /Department is required/);
  assert.equal(await db.sale.count({ where: { businessId: a.id } }), 0);
  const firstInput = saleInput(a, main, "100", [north.id, south.id, retail.id]);
  const first = workflowSuccess(await commercial.createMixedSaleAction(firstInput));
  assert.equal((await commercial.createMixedSaleAction(firstInput)).applied, false);
  const second = workflowSuccess(await commercial.createMixedSaleAction(saleInput(a, main, "60", [north.id, wholesale.id])));
  const concealed = workflowSuccess(await commercial.createMixedSaleAction(saleInput(a, hidden.id, "30", [south.id, retail.id])));
  assert.match((await save("SALE", second, [north.id, retail.id, wholesale.id], 1)).error, /Choose one/);
  assert.match((await tags.getReportingTagRecordAction({ target: "SALE", recordId: foreignSale })).error, /access denied/);

  const groups = await report({ groupBy: [region.id, department.id] });
  assert.equal(groups.rows.length, 3);
  assert.deepEqual(groups.totals, [{ currency: "INR", amount: "190.00" }]);
  assert.deepEqual(groups.groups.find((group) => group.labels.join("/") === "North + South/Retail"),
    { labels: ["North + South", "Retail"], count: 1, currency: "INR", amount: "100.00" });
  assert.deepEqual((await report({ valueIds: [north.id, south.id, retail.id] })).totals, [{ currency: "INR", amount: "130.00" }]);
  assert.deepEqual((await report({ valueIds: [north.id, retail.id] })).rows.map((row) => row.id), [first]);
  assert.match((await tags.getTaggedReportAction({ target: "SALE", valueIds: [foreignValue.id] })).error, /outside this business/);
  assert.match(await (await exportReport({ groupBy: [region.id, department.id] }, true)).text(), /"North \+ South","Retail","1","INR",100\.00/);

  const orderId = workflowSuccess(await workflow.confirmFulfillmentOrderAction(request({ warehouseId: main,
    lines: [{ productId: a.productId, quantity: 1 }], tagValueIds: [south.id] })));
  assert.equal(data(await tags.getReportingTagRecordAction({ target: "FULFILLMENT_ORDER", recordId: orderId })).selections[0].valueId, south.id);
  const supplyId = workflowSuccess(await workflow.createReplenishmentOrderAction(request({ warehouseId: main,
    lines: [{ productId: a.productId, quantity: 1 }], tagValueIds: [south.id] })));
  assert.equal(data(await tags.getReportingTagRecordAction({ target: "REPLENISHMENT_ORDER", recordId: supplyId })).selections[0].valueName, "South");
  const invoiceInput = { warehouseId: main, kind: "INVOICE", sourceType: "SALE", sourceId: first };
  const preview = data(await documents.getDocumentSourceAction(invoiceInput));
  const invoiceId = data(await documents.issueDocumentAction(request({ ...invoiceInput, sourceVersion: preview.sourceVersion,
    templateId: null, templateVersion: 1, tagValueIds: [north.id, retail.id] }))).id;
  const invoiceReport = data(await tags.getTaggedReportAction({ target: "INVOICE", valueIds: [north.id] }));
  assert.deepEqual(invoiceReport.rows.map(({ id, amount }) => [id, amount]), [[invoiceId, "100.00"]]);
  const corrected = data(await documents.issueDocumentAction(request({ ...invoiceInput, sourceVersion: preview.sourceVersion,
    templateId: null, templateVersion: 1, tagValueIds: [north.id, retail.id], replacesId: invoiceId, reason: "Correction fixture" }))).id;
  assert.deepEqual(data(await tags.getTaggedReportAction({ target: "INVOICE" })).rows.map((row) => row.id), [corrected]);

  const supplierSale = workflowSuccess(await commercial.createMixedSaleAction(request({ warehouseId: hidden.id, customerId: a.customerId,
    addressId: a.addressId, tagValueIds: [south.id, retail.id], lines: [{ mode: "DROPSHIP", productId: a.productId, quantity: 1, unitPrice: "10", taxRate: "0" }] })));
  const supplierLine = await db.saleItem.findFirstOrThrow({ where: { saleId: supplierSale } });
  const supplierPO = workflowSuccess(await commercial.createDropshipPurchaseAction(request({ warehouseId: hidden.id, lineId: supplierLine.id,
    supplierId: a.supplierId, quantity: 1, unitCost: "40", discount: "10", taxRate: "5", tagValueIds: [south.id] })));
  assert.deepEqual(data(await tags.getTaggedReportAction({ target: "PURCHASE", valueIds: [south.id] })).rows.map(({ id, amount }) => [id, amount]),
    [[supplierPO, "37.80"]]);

  const returned = await returns.createReturnAction({ reason: "Synthetic return to value in reporting", items: [{ productId: a.productId,
    quantity: 1, unitPrice: 25, totalPrice: 25 }] });
  assert.equal(returned.errorMessage, null);
  assert.match((await save("CREDIT", returned.data.id, [south.id])).error, /record not found/i);
  assert.equal((await returns.approveReturnAction(returned.data.id)).errorMessage, null);
  const effects = async () => [await db.transaction.count({ where: { businessId: a.id } }), await db.stockMovement.count({ where: { businessId: a.id } })];
  const beforeCredit = await effects();
  const creditRequest = request({ target: "CREDIT", recordId: returned.data.id, valueIds: [south.id], version: 0 });
  const creditResults = (await Promise.all([tags.saveReportingTagRecordAction(creditRequest), tags.saveReportingTagRecordAction(creditRequest)])).map(data);
  assert.deepEqual(creditResults.map((row) => row.applied).sort(), [false, true]);
  assert.equal(await db.reportingReturnCredit.count({ where: { businessId: a.id } }), 1);
  assert.deepEqual(data(await tags.getTaggedReportAction({ target: "CREDIT", valueIds: [south.id] })).totals, [{ currency: "INR", amount: "25.00" }]);
  assert.deepEqual(await effects(), beforeCredit);

  const competing = await Promise.all([save("ITEM", a.productId, [north.id], 1), save("ITEM", a.productId, [south.id], 1)]);
  assert.equal(competing.filter((row) => row.data?.applied).length, 1);
  assert.match(competing.find((row) => row.error).error, /another session/);
  data(await save("CUSTOMER", a.customerId, [south.id], 1));
  assert.deepEqual((await report({ valueIds: [north.id] })).totals, [{ currency: "INR", amount: "160.00" }]);

  data(await tags.saveReportingTagValueAction({ ...north, name: "Northern", version: 1 }));
  data(await tags.saveReportingTagValueAction({ ...north, name: "Northern", archived: true, version: 2 }));
  const historical = await report({ valueIds: [north.id], groupBy: [region.id] });
  assert.equal(historical.rows.length, 2);
  assert.ok(historical.groups.some((group) => group.labels[0] === "Northern (archived) + South"));
  assert.ok(historical.rows[0].tags.some((entry) => entry.valueName === "North" && entry.currentName === "Northern" && entry.archived));
  assert.match((await save("VENDOR", a.supplierId, [north.id], 1)).error, /archived/);
  data(await save("SALE", first, [north.id, south.id, retail.id], 1));
  const saleTags = data(await tags.getReportingTagRecordAction({ target: "SALE", recordId: first }));
  assert.equal(saleTags.history.length, 2);
  assert.ok(saleTags.selections.some((entry) => entry.valueName === "North"));
  const set = await db.reportingTagSet.findFirstOrThrow({ where: { businessId: a.id, recordId: first, target: "SALE" }, include: { revisions: true } });
  await assert.rejects(db.reportingTagRevision.update({ where: { id: set.revisions[0].id }, data: { selections: [] } }), /immutable/);
  assert.deepEqual((await db.expense.findUniqueOrThrow({ where: { id: originalExpense.id } })).tags, ["legacy-import", "rent"]);

  const employee = users["employee-a"];
  const member = await db.businessUser.findFirstOrThrow({ where: { businessId: a.id, userId: employee.id } });
  await db.warehouseGrant.create({ data: { businessId: a.id, warehouseId: main, memberId: member.id, canView: true, canPack: false } });
  fixture.setSession(employee.userId, a.id);
  const permitted = await report({});
  assert.deepEqual(new Set(permitted.rows.map((row) => row.id)), new Set([first, second]));
  assert.equal(permitted.rows.every((row) => row.amount === null), true);
  assert.equal(permitted.totals.length, 0);
  assert.equal((await exportReport({ warehouseId: hidden.id })).status, 403);
  assert.equal((await exportReport({ target: "INVOICE" })).status, 403);
  assert.equal((await exportReport({ target: "CUSTOMER" })).status, 403);
  const staffCsv = await exportReport({});
  assert.match(staffCsv.headers.get("cache-control"), /private, no-store/);
  const contents = await staffCsv.text();
  assert.doesNotMatch(contents, /HIDDEN-TAG|100\.00|60\.00|30\.00|777\.00/);
  assert.match((await save("SALE", concealed, [south.id, retail.id], 1)).error, /access denied/);
  assert.match((await save("SALE", second, [north.id, wholesale.id], 1)).error, /access denied/);
  assert.match((await tags.saveReportingTagValueAction({ ...south, name: "South changed", version: 1 })).error, /administrator/);
});

test("connection administration, callbacks, refresh and queued work enforce tenant and credential boundaries", async () => {
  const { randomBytes } = require("node:crypto");
  const { mintFixtureCredential } = await import("../lib/connections/fixture-credential.mjs");
  const actions = require("../actions/connections.ts");
  const registry = require("../lib/connections/registry.ts");
  const { localConsent } = require("../lib/connections/authorization.ts");
  const vault = require("../lib/connections/credential-vault.ts");
  const { providerCredential } = require("../lib/connections/provider.ts");
  const { POST } = require("../app/(main)/settings/connections/callback/[provider]/route.ts");
  const { GET } = require("../app/(main)/settings/connections/authorize/[attemptId]/route.ts");
  const { users, businesses: { a, b } } = await seedWorkspaceFixtures(db, "connection-test-" + randomUUID());
  const signingKey = randomBytes(32);
  const vaultKeys = { first: randomBytes(32).toString("base64"), next: randomBytes(32).toString("base64") };
  const local = { SEED_CONNECTION_KEYS: JSON.stringify(vaultKeys), SEED_CONNECTION_ACTIVE_KEY: "first", SEED_LOCAL_TEST_CONNECTIONS: "1",
    SEED_CONNECTION_ORIGIN: "http://127.0.0.1:3000", SEED_LOCAL_CONNECTION_SIGNING_KEY: signingKey.toString("base64") };
  const previous = Object.fromEntries(Object.keys(local).map((name) => [name, process.env[name]]));
  Object.assign(process.env, local);
  const provider = "local-test";
  const credentialValues = [];
  const emittedMessages = [];
  const native = { error: console.error, warn: console.warn, log: console.log };
  for (const method of Object.keys(native)) console[method] = (...args) => emittedMessages.push(args.map(String).join(" "));
  const checked = (result) => { assert.equal(result.error, null); return result.data; };
  const owner = () => fixture.setSession(users["owner-a"].userId, a.id);
  const mint = (account, kind = "api", expiresAt = Date.now() + 300000) => {
    const token = mintFixtureCredential(signingKey, { kind, businessId: a.id, account, expiresAt });
    credentialValues.push(token);
    return token;
  };
  const queue = (connectionId, capability = "fixture.read", businessId = a.id) => registry.captureConnectionWork({ businessId, connectionId, capability });
  const callbacks = (candidate, headers = {}, routeProvider = provider) => POST(new Request(`${local.SEED_CONNECTION_ORIGIN}/settings/connections/callback/${routeProvider}`, {
    method: "POST", headers: { host: "127.0.0.1:3000", origin: local.SEED_CONNECTION_ORIGIN, ...headers },
    body: new URLSearchParams({ attemptId: candidate.attemptId, state: candidate.state, approve: "1" }),
  }), { params: Promise.resolve({ provider: routeProvider }) });
  const credentialRow = (id) => db.integrationCredential.findUniqueOrThrow({ where: { connectionId_businessId: { connectionId: id, businessId: a.id } } });
  const assertRedacted = (content) => {
    for (const token of credentialValues) assert.equal(content.includes(token), false, "Response or log exposed a credential");
  };

  try {
    owner();
    const apiKey = mint("workbench-api");
    const api = { provider, apiKey };
    assert.equal((await actions.saveApiConnectionAction({ provider, apiKey: mint("already-expired", "api", Date.now() - 1) })).code, "EXPIRED");
    const registered = (await Promise.all([actions.saveApiConnectionAction(api), actions.saveApiConnectionAction(api)])).map(checked);
    const apiId = registered[0].id;
    assert.equal(registered[1].id, apiId);
    assert.deepEqual(registered.map((value) => value.applied).sort(), [false, true]);
    assert.equal(checked(await actions.testConnectionAction(apiId)).id, apiId);
    const summary = checked(await actions.getConnectionsAction()).connections[0];
    assert.equal(summary.status, "ACTIVE");
    assert.equal(summary.health, "HEALTHY");
    assert.deepEqual(summary.scopes, ["fixture:read"]);
    assert.match(summary.lastCheckedAt, /^\d{4}-/);
    assertRedacted(JSON.stringify(summary));
    assert.doesNotMatch(JSON.stringify(summary), /ciphertext|refreshToken|credentialId|keyId/);
    assertRedacted(JSON.stringify(await credentialRow(apiId)));
    await assert.rejects(queue(apiId, "fixture.write"), { code: "SCOPE_MISMATCH" });
    await assert.rejects(queue(apiId, "fixture.read", b.id), { code: "NOT_FOUND" });

    fixture.setSession(users["employee-a"].userId, a.id);
    assert.equal((await actions.getConnectionsAction()).code, "ACCESS_DENIED");
    fixture.setSession(users["owner-b"].userId, b.id);
    assert.equal((await actions.testConnectionAction(apiId)).code, "NOT_FOUND");
    assert.equal((await actions.changeConnectionStatusAction({ connectionId: apiId, change: "disconnect" })).code, "NOT_FOUND");
    assert.equal((await actions.saveApiConnectionAction(api)).code, "INVALID_CREDENTIAL");

    owner();
    const started = checked(await actions.beginAuthorizationAction({ provider, accountHint: "workbench-session" }));
    assert.match(started.to, /\/authorize\/[a-f0-9-]{36}$/);
    const attemptId = started.to.split("/").at(-1);
    const state = await localConsent(attemptId);
    const page = await GET(new Request(local.SEED_CONNECTION_ORIGIN + started.to, { headers: { host: "127.0.0.1:3000" } }),
      { params: Promise.resolve({ attemptId }) });
    assert.equal(page.status, 200);
    assert.match(page.headers.get("cache-control"), /no-store/);
    assert.equal(page.headers.get("referrer-policy"), "same-origin");
    assertRedacted(await page.text());
    assert.equal((await callbacks({ ...state, state: randomBytes(32).toString("base64url") })).status, 400);
    assert.equal((await callbacks(state, { origin: "http://wrong.invalid" })).status, 400);
    assert.equal((await callbacks(state, { origin: "null" })).status, 400);
    assert.equal((await callbacks(state, {}, "other-provider")).status, 400);
    fixture.setSession(users["owner-b"].userId, b.id);
    assert.equal((await callbacks(state)).status, 400);
    await db.businessUser.create({ data: { businessId: a.id, userId: users["owner-b"].id, role: "BUSINESS_OWNER" } });
    fixture.setSession(users["owner-b"].userId, a.id);
    assert.equal((await callbacks(state)).status, 400);
    owner();
    const completions = await Promise.all([callbacks(state), callbacks(state)]);
    assert.deepEqual(completions.map((response) => response.status).sort(), [303, 400]);
    assert.equal((await db.integrationAuthorization.findUniqueOrThrow({ where: { id: attemptId } })).sealedState, null);
    const delegated = checked(await actions.getConnectionsAction()).connections.find((connection) => connection.authMethod === "DELEGATED");
    assert.equal(delegated.status, "ACTIVE");
    const expiredAttemptId = checked(await actions.beginAuthorizationAction({ provider, accountHint: "expired-attempt" })).to.split("/").at(-1);
    const expiredState = await localConsent(expiredAttemptId);
    await db.integrationAuthorization.update({ where: { id: expiredAttemptId }, data: { expiresAt: new Date(Date.now() - 5000) } });
    assert.match(await (await callbacks(expiredState)).text(), /expired/);

    const old = await credentialRow(delegated.id);
    const binding = { purpose: "credential", businessId: a.id, reference: delegated.id };
    const tokens = vault.openConnectionSecret(old.sealed, binding, providerCredential).value;
    assert.equal(tokens.method, "DELEGATED");
    credentialValues.push(tokens.accessToken, tokens.refreshToken);
    const expiredAccess = mint("workbench-session", "access", Date.now() - 5000);
    await db.integrationCredential.update({ where: { id: old.id }, data: { sealed: vault.sealConnectionSecret({ ...tokens, accessToken: expiredAccess }, binding) } });
    await db.integrationConnection.update({ where: { id: delegated.id }, data: { expiresAt: new Date(Date.now() - 5000) } });
    const delegatedWork = await queue(delegated.id);
    const health = await Promise.all([actions.testConnectionAction(delegated.id), actions.testConnectionAction(delegated.id),
      registry.runConnectionWork(delegatedWork, async () => "fixture read")]);
    assert.equal(checked(health[0]).id, delegated.id);
    assert.equal(checked(health[1]).id, delegated.id);
    assert.equal(health[2], "fixture read");
    const rotated = await credentialRow(delegated.id);
    assert.equal(rotated.version, old.version + 1);
    const refreshed = vault.openConnectionSecret(rotated.sealed, binding, providerCredential).value;
    assert.equal(refreshed.refreshToken === tokens.refreshToken, false, "Refresh token should rotate once");
    credentialValues.push(refreshed.accessToken, refreshed.refreshToken);
    assertRedacted(JSON.stringify(await actions.getConnectionsAction()));
    assert.throws(() => vault.openConnectionSecret(rotated.sealed, { ...binding, businessId: b.id }, providerCredential), { code: "NOT_CONFIGURED" });
    const reconnect = checked(await actions.beginAuthorizationAction({ provider, accountHint: "workbench-session", connectionId: delegated.id }));
    const pendingReconnect = await localConsent(reconnect.to.split("/").at(-1));
    checked(await actions.changeConnectionStatusAction({ connectionId: delegated.id, change: "disconnect" }));
    assert.match(await (await callbacks(pendingReconnect)).text(), /connection changed/i);
    await assert.rejects(registry.runConnectionWork(delegatedWork, async () => { throw new Error("Must not run"); }), { code: "DISCONNECTED" });

    const queued = await queue(apiId);
    checked(await actions.changeConnectionStatusAction({ connectionId: apiId, change: "pause" }));
    await assert.rejects(registry.runConnectionWork(queued, async () => { throw new Error("Must not run"); }), { code: "PAUSED" });
    checked(await actions.changeConnectionStatusAction({ connectionId: apiId, change: "resume" }));
    await assert.rejects(registry.runConnectionWork(queued, async () => { throw new Error("Must not run"); }), { code: "STALE_WORK" });
    const waiting = await queue(apiId);
    checked(await actions.changeConnectionStatusAction({ connectionId: apiId, change: "disconnect" }));
    assert.equal((await credentialRow(apiId)).sealed, null);
    assert.equal((await actions.testConnectionAction(apiId)).code, "DISCONNECTED");
    await assert.rejects(registry.runConnectionWork(waiting, async () => { throw new Error("Must not run"); }), { code: "DISCONNECTED" });
    const newApiKey = mint("workbench-api");
    assert.equal(checked(await actions.saveApiConnectionAction({ provider, apiKey: newApiKey, connectionId: apiId })).id, apiId);
    await assert.rejects(registry.runConnectionWork(waiting, async () => { throw new Error("Must not run"); }), { code: "STALE_WORK" });

    process.env.SEED_CONNECTION_ACTIVE_KEY = "next";
    checked(await actions.testConnectionAction(apiId));
    assert.equal((await credentialRow(apiId)).sealed.keyId, "next");
    process.env.SEED_LOCAL_CONNECTION_SIGNING_KEY = randomBytes(32).toString("base64");
    assert.equal((await actions.testConnectionAction(apiId)).code, "INVALID_CREDENTIAL");
    const failed = checked(await actions.getConnectionsAction()).connections.find((row) => row.id === apiId);
    assert.equal(failed.status, "AUTH_REQUIRED");
    assert.equal(failed.health, "FAILED");
    assert.match(failed.lastError, /provider rejected/i);
    assertRedacted(JSON.stringify(failed));
    assertRedacted(emittedMessages.join("\n"));
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    Object.assign(console, native);
  }
});
