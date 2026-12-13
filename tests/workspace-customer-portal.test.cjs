/* eslint-disable @typescript-eslint/no-require-imports -- Load the workspace server actions with isolated session fixtures. */
const assert = require("node:assert/strict");
const { randomUUID, createHmac } = require("node:crypto");
const { before, after, test } = require("node:test");
const path = require("node:path");
const { openWorkspaceDatabase } = require("../scripts/workspace-services.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const session = require("./action-context.cjs");

let db, appDb, hooks, access, portal, invoice, read, payments, stripe, webhook, documents, sales, orders, packing, parties, warehouses, file;
const secret = "whsec_workspace_fixture_only";
const providerId = (prefix) => prefix + randomUUID().replaceAll("-", "");

before(async () => {
  db = await openWorkspaceDatabase();
  const mock = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({ "@/supabase/server": mock, "next/headers": mock, "next/cache": mock });
  appDb = require("../prisma/client.ts").default;
  access = require("../lib/customer-portal/access.ts");
  portal = require("../actions/customer-portal.ts");
  invoice = require("../lib/customer-portal/documents.ts");
  read = require("../lib/customer-portal/read.ts");
  payments = require("../lib/customer-portal/payments.ts");
  stripe = require("../lib/customer-portal/stripe.ts");
  webhook = require("../lib/customer-portal/webhook.ts");
  documents = require("../actions/documents.ts");
  sales = require("../actions/dropship.ts");
  orders = require("../actions/order-workflow.ts");
  packing = require("../actions/packing.ts");
  parties = require("../actions/parties.ts");
  warehouses = require("../actions/warehouses.ts");
  file = require("../app/portal/invoices/[documentId]/route.ts");
});
after(async () => {
  await Promise.all([db?.$disconnect(), appDb?.$disconnect()]);
  hooks?.deregister();
});

function ok(response) {
  assert.equal(response.error, null);
  return response.data ?? response;
}
const identity = () => ({ id: randomUUID(), email: providerId("customer") + "@example.test" });
const form = (fields) => {
  const value = new FormData();
  for (const [key, entry] of Object.entries(fields)) value.set(key, entry);
  return value;
};
const login = (principal, shop) => session.setSession(principal.id, shop, {
  email: principal.email, email_confirmed_at: "2026-12-05T00:00:00Z",
});
const staff = (ctx, key = "owner-a") => session.setSession(ctx.seed.users[key].userId, ctx.businessId);
const invite = (ctx, partyId = ctx.partyId) => db.$transaction((tx) => access.makeInvite(tx, {
  businessId: ctx.businessId, partyId, createdBy: ctx.seed.users["owner-a"].id, hours: 1,
}));

async function fixture() {
  const seed = await seedWorkspaceFixtures(db, "portal-" + randomUUID());
  const ctx = { seed, businessId: seed.businesses.a.id, warehouseId: "default:" + seed.businesses.a.id,
    productId: seed.businesses.a.productId, partyId: seed.businesses.a.customerId, identity: identity(), other: identity() };
  await db.party.update({ where: { id: ctx.partyId }, data: { email: ctx.identity.email } });
  const otherParty = await db.party.create({ data: { businessId: ctx.businessId, type: "CUSTOMER",
    name: "Customer B", email: ctx.other.email, notes: "Customer B internal notes" } });
  ctx.otherScope = { businessId: ctx.businessId, partyId: otherParty.id };
  staff(ctx);
  return ctx;
}

async function onboardedFixture() {
  const seed = await seedWorkspaceFixtures(db, "portal-onboarding-" + randomUUID());
  const { createBusinessAction } = require("../actions/businesses.ts");
  const { createCategoryAction } = require("../actions/categories.ts");
  const { createProductAction } = require("../actions/products.ts");
  const saved = ({ data, errorMessage }) => { assert.equal(errorMessage, null); return data; };
  session.setSession(seed.users["owner-a"].userId, undefined);
  const business = saved(await createBusinessAction({ name: "Portal onboarding fixture" }));
  assert.equal(await db.account.count({ where: { businessId: business.id } }), 8);
  session.setSession(seed.users["owner-a"].userId, business.id);
  ok(await warehouses.createWarehouseAction({ code: "WORKFLOW", name: "Workflow warehouse" }));
  const warehouse = await db.warehouse.findFirstOrThrow({ where: { businessId: business.id, code: "WORKFLOW" } });
  const phone = "+1" + String(Number.parseInt(randomUUID().slice(0, 8), 16)).padStart(10, "0");
  await db.user.update({ where: { id: seed.users["employee-a"].id }, data: { phone } });
  ok(await warehouses.addWarehouseMemberAction(phone));

  const category = saved(await createCategoryAction({ name: "Workflow category" }));
  const product = saved(await createProductAction({ name: "Workflow product", sku: "WORK-" + randomUUID(),
    categoryId: category.id, costPrice: 60, sellingPrice: 100, taxRate: 0, discountRate: 0 }));
  const supplier = saved(await parties.createPartyAction({ name: "Workflow supplier", type: "SUPPLIER" }));
  const scope = { warehouseId: warehouse.id };
  const opening = ok(await orders.createReplenishmentOrderAction({
    ...scope, operationId: randomUUID(), supplierId: supplier.id, lines: [{ productId: product.id, quantity: 8 }],
  }));
  const openingLine = await db.replenishmentOrderLine.findFirstOrThrow({ where: { orderId: opening.id } });
  ok(await orders.postReplenishmentReceiptAction({
    ...scope, lineId: openingLine.id, operationId: randomUUID(), quantity: 8,
  }));

  const customerIdentity = identity();
  const other = identity();
  const primary = saved(await parties.createPartyAction({
    name: "Workflow customer", type: "CUSTOMER", email: customerIdentity.email,
    addresses: [{ addressType: "SHIPPING", line1: "1 Fixture Lane", city: "Fixture City", state: "Fixture State", zipCode: "000000" }],
  }));
  const second = saved(await parties.createPartyAction({ name: "Second workflow customer", type: "CUSTOMER", email: other.email }));
  const address = await db.address.findFirstOrThrow({ where: { partyId: primary.id, addressType: "SHIPPING" } });
  seed.businesses.a = { ...seed.businesses.a, id: business.id, addressId: address.id, supplierId: supplier.id };
  return { seed, businessId: business.id, warehouseId: warehouse.id, productId: product.id,
    partyId: primary.id, identity: customerIdentity, other, otherScope: { businessId: business.id, partyId: second.id } };
}

async function issue(ctx, partyId = ctx.partyId) {
  const sale = ok(await sales.createMixedSaleAction({ warehouseId: ctx.warehouseId, customerId: partyId, operationId: randomUUID(),
    lines: [{ productId: ctx.productId, mode: "WAREHOUSE", quantity: 1, unitPrice: "100.00", taxRate: "0" }] }));
  await db.sale.update({ where: { id: sale.id }, data: { notes: "PRIVATE INTERNAL REMARK" } });
  return issueSaleInvoice(ctx, sale.id);
}

async function issueSaleInvoice(ctx, saleId) {
  const source = { kind: "INVOICE", sourceType: "SALE", sourceId: saleId, warehouseId: ctx.warehouseId };
  const preview = ok(await documents.getDocumentSourceAction(source));
  const setup = ok(await documents.getDocumentSetupAction("INVOICE"));
  const { id } = ok(await documents.issueDocumentAction({ ...source, sourceVersion: preview.sourceVersion,
    templateId: setup.defaultTemplate.id, templateVersion: setup.defaultTemplate.version, operationId: randomUUID() }));
  return { documentId: id, saleId };
}

async function withInvoice() {
  const ctx = await fixture();
  await access.enroll(db, (await invite(ctx)).token, ctx.identity);
  Object.assign(ctx, await issue(ctx));
  await db.$transaction((tx) => invoice.setInvoicePublication(tx, ctx.businessId, ctx.documentId, true, ctx.seed.users["owner-a"].id));
  return ctx;
}
const merchant = (ctx) => ({ businessId: ctx.businessId, live: false, webhookSecret: secret, key: "sk_test_fixture_only" });

function fakeGateway(ctx) {
  const requests = [];
  const sessions = new Map();
  return {
    requests, sessions,
    gateway: stripe.createStripe(merchant(ctx), async (url, options) => {
      const route = new URL(url);
      assert.equal(route.origin, "https://api.stripe.com");
      requests.push({ route: route.pathname, options });
      if (route.pathname === "/v1/refunds") return Response.json({ data: [], has_more: false });
      if (route.pathname === "/v1/checkout/sessions") {
        const input = options.body;
        const id = input.get("client_reference_id");
        assert.equal(options.headers["Idempotency-Key"], "seed-portal-checkout-" + id);
        let row = [...sessions.values()].find((item) => item.client_reference_id === id);
        if (!row) {
          row = { object: "checkout.session", id: providerId("cs_test_"), client_reference_id: id,
            livemode: false, mode: "payment", status: "open", payment_status: "unpaid", payment_intent: null,
            amount_total: Number(input.get("line_items[0][price_data][unit_amount]")),
            currency: input.get("line_items[0][price_data][currency]"),
            metadata: { seed_portal_attempt: id, seed_portal_invoice: input.get("metadata[seed_portal_invoice]") },
            url: "https://checkout.stripe.com/c/pay/" + id,
          };
          sessions.set(row.id, row);
        }
        return Response.json(row);
      }
      const row = sessions.get(route.pathname.split("/")[4]);
      assert.ok(row);
      if (route.pathname.endsWith("/expire")) {
        row.status = "expired";
        row.url = null;
      }
      return Response.json(row);
    }),
  };
}

const captured = (state) => ({ ...state, status: "complete", payment_status: "paid", payment_intent: providerId("pi_"), url: null });
function signed(resource, kind = "checkout.session.completed", eventId = providerId("evt_"), options = {}) {
  const { timestamp = Math.floor(Date.now() / 1000), livemode = false, key = secret } = options;
  const body = JSON.stringify({ id: eventId, type: kind, livemode, data: { object: resource } });
  const hash = createHmac("sha256", key).update(timestamp + "." + body).digest("hex");
  return new Request("http://127.0.0.1:3000/api/portal/stripe", { method: "POST",
    headers: { "Stripe-Signature": "t=" + timestamp + ",v1=" + hash }, body });
}
const send = async (ctx, fake, request) => (await webhook.receiveStripeWebhook(db, fake.gateway, merchant(ctx), request)).status;
const balance = async (saleId) => (await db.sale.findUniqueOrThrow({ where: { id: saleId } })).balanceAmount.toFixed(2);
const activity = (ctx, ref) => db.transaction.findMany({ where: { saleId: ctx.saleId, businessId: ctx.businessId, reference: { startsWith: ref } } });

async function start(ctx, fake) {
  const url = await payments.beginPortalCheckout(db, merchant(ctx), fake.gateway, ctx.identity, ctx.documentId);
  assert.match(url, /^https:\/\/checkout\.stripe\.com\//);
  const state = [...fake.sessions.values()].at(-1);
  const attempt = await db.portalPayment.findUniqueOrThrow({ where: { sessionId: state.id } });
  return { state, attempt };
}

test("new business and warehouse reconcile mixed order, purchase receipt, FIFO, dispatch, and portal payment end to end", async () => {
  const ctx = await onboardedFixture();
  const base = { warehouseId: ctx.warehouseId };
  const supplierId = ctx.seed.businesses.a.supplierId;
  const inventory = () => db.inventory.findUniqueOrThrow({ where: {
    productId_warehouseId: { productId: ctx.productId, warehouseId: ctx.warehouseId },
  }, select: { quantity: true, reservedQty: true, orderReservedQty: true, availableQty: true } });
  const member = await db.businessUser.findUniqueOrThrow({ where: {
    businessId_userId: { businessId: ctx.businessId, userId: ctx.seed.users["employee-a"].id },
  } });
  const foreign = ctx.seed.businesses.b.id;
  const grant = { canView: true, canReceive: true, canPack: true, canTransfer: false };
  ok(await warehouses.setWarehouseGrantAction({ ...base, memberId: member.id, grant }));
  const orderInput = {
    ...base, operationId: randomUUID(), customerId: ctx.partyId, addressId: ctx.seed.businesses.a.addressId,
    lines: [
      { productId: ctx.productId, mode: "WAREHOUSE", quantity: 10, unitPrice: "100.00", taxRate: "0" },
      { productId: ctx.productId, mode: "DROPSHIP", quantity: 1, unitPrice: "150.00", taxRate: "0" },
    ],
  };
  const [sale, saleReplay] = (await Promise.all([1, 2].map(() => sales.createMixedSaleAction(orderInput)))).map(ok);
  assert.equal(sale.id, saleReplay.id);
  const items = await db.saleItem.findMany({ where: { saleId: sale.id }, include: { fulfillmentLine: true } });
  const warehouseLine = items.find((line) => line.fulfillmentMode === "WAREHOUSE").fulfillmentLine;
  const dropshipItem = items.find((line) => line.fulfillmentMode === "DROPSHIP");
  assert.equal(warehouseLine.allocated, 8);
  assert.equal(await db.integrationEvent.count({ where: {
    businessId: ctx.businessId, orderId: warehouseLine.orderId, type: "order.confirmed",
  } }), 1);
  assert.deepEqual(await inventory(), { quantity: 8, reservedQty: 8, orderReservedQty: 8, availableQty: 0 });
  assert.equal(await balance(sale.id), "1150.00");

  const purchase = ok(await orders.createReplenishmentOrderAction({
    ...base, operationId: randomUUID(), supplierId, lines: [{ productId: ctx.productId, quantity: 2 }],
  }));
  const replenishment = await db.replenishmentOrderLine.findFirstOrThrow({ where: { orderId: purchase.id } });
  const receipt = { ...base, operationId: randomUUID(), lineId: replenishment.id, quantity: 2 };
  staff(ctx, "employee-a");
  assert.equal((await warehouses.getWarehouseInventoryAction({ warehouseId: "default:" + foreign })).status, 404);
  assert.match((await orders.postReplenishmentReceiptAction({ ...receipt, quantity: 3 })).error, /exceeds/);
  const receipts = (await Promise.all([1, 2].map(() => orders.postReplenishmentReceiptAction(receipt)))).map(ok);
  assert.equal(receipts.filter(({ applied }) => applied).length, 1);
  assert.equal((await db.fulfillmentOrderLine.findUniqueOrThrow({ where: { id: warehouseLine.id } })).allocated, 10);
  assert.deepEqual(await inventory(), { quantity: 10, reservedQty: 10, orderReservedQty: 10, availableQty: 0 });

  const parcel = ok(await packing.createWarehousePackageAction({
    ...base, operationId: randomUUID(), orderId: warehouseLine.orderId, lines: [{ lineId: warehouseLine.id, quantity: 10 }],
  }));
  const parcelScope = { ...base, packageId: parcel.id };
  ok(await packing.updateWarehousePackageAction({ ...parcelScope, operationId: randomUUID(), change: "pack" }));
  const dispatch = { ...parcelScope, operationId: randomUUID(), change: "ship", shippedOn: "2026-12-05",
    carrier: "Fixture Carrier", tracking: "READINESS-LOCAL" };
  const dispatches = (await Promise.all([1, 2].map(() => packing.updateWarehousePackageAction(dispatch)))).map(ok);
  assert.equal(dispatches.filter(({ applied }) => applied).length, 1);
  assert.deepEqual(await inventory(), { quantity: 0, reservedQty: 0, orderReservedQty: 0, availableQty: 0 });
  assert.equal(await db.stockMovement.count({ where: { businessId: ctx.businessId, warehouseId: ctx.warehouseId, reference: purchase.id, type: "IN" } }), 1);
  assert.equal(await db.stockMovement.count({ where: { businessId: ctx.businessId, warehouseId: ctx.warehouseId, reference: parcel.id, type: "OUT" } }), 1);

  staff(ctx);
  const dropship = ok(await sales.createDropshipPurchaseAction({
    ...base, operationId: randomUUID(), lineId: dropshipItem.id, supplierId, quantity: 1, unitCost: "60.00", taxRate: "0",
  }));
  const supplierLine = await db.dropshipPurchaseLine.findFirstOrThrow({ where: { purchaseId: dropship.id } });
  const supply = { ...base, lineId: supplierLine.id, quantity: 1 };
  ok(await sales.recordSupplierUpdateAction({ ...supply, change: "confirm", reference: "CONFIRM-1" }));
  ok(await sales.recordSupplierUpdateAction({ ...supply, change: "dispatch", reference: "DISPATCH-1",
    tracking: "READINESS-SUPPLIER", carrier: "Fixture Supplier Carrier" }));
  assert.equal((await db.purchase.findUniqueOrThrow({ where: { id: dropship.id } })).balanceAmount.toFixed(2), "60.00");
  const beforePayment = await inventory();
  assert.deepEqual(beforePayment, { quantity: 0, reservedQty: 0, orderReservedQty: 0, availableQty: 0 });
  Object.assign(ctx, await issueSaleInvoice(ctx, sale.id));
  assert.equal((await portal.manageCustomerPortalAction({}, form({ operation: "publish", record: ctx.documentId }))).message, "Invoice published.");
  await access.enroll(db, (await invite(ctx)).token, ctx.identity);
  await access.enroll(db, (await invite(ctx, ctx.otherScope.partyId)).token, ctx.other);
  const customer = await access.requirePortalAccount(db, ctx.identity, ctx.businessId);
  const shipments = await read.readPortalShipments(db, customer, 1);
  assert.equal(shipments.shipments[0].shipment.tracking, "READINESS-LOCAL");
  assert.equal(shipments.dropship[0].tracking, "READINESS-SUPPLIER");
  assert.deepEqual(await read.readPortalShipments(db, ctx.otherScope, 1), { shipments: [], dropship: [] });
  assert.equal((await read.readPortalInvoices(db, customer, 1)).invoices[0].sale.balanceAmount.toFixed(2), "1150.00");

  const fake = fakeGateway(ctx);
  await assert.rejects(payments.beginPortalCheckout(db, merchant(ctx), fake.gateway, ctx.other, ctx.documentId), /unavailable/);
  const { state, attempt } = await start(ctx, fake);
  assert.equal(state.amount_total, 115000);
  const paid = captured(state);
  fake.sessions.set(state.id, paid);
  const eventId = providerId("evt_");
  assert.deepEqual(await Promise.all([1, 2].map(() => send(ctx, fake, signed(paid, undefined, eventId)))), [204, 204]);
  assert.equal(await balance(sale.id), "0.00");
  assert.equal((await db.portalPayment.findUniqueOrThrow({ where: { id: attempt.id } })).status, "PAID");
  assert.deepEqual((await activity(ctx, "stripe:")).map(({ amount }) => amount.toFixed(2)), ["1150.00"]);
  assert.deepEqual(await inventory(), beforePayment);
  assert.equal((await db.warehousePackage.findUniqueOrThrow({ where: { id: parcel.id } })).status, "SHIPPED");
  const { readDashboardSales } = require("../lib/dashboard-data.ts");
  const report = await readDashboardSales(db, { userId: ctx.seed.users["owner-a"].userId, businessId: ctx.businessId });
  assert.deepEqual(report.summary, { sales: "1150.00", paid: "1150.00", balance: "0.00", count: 1 });
  assert.equal(report.recent[0].paymentStatus, "Paid");
});

test("verified invitations expire and revoke independently of staff, and simultaneous acceptance has one membership", async () => {
  const ctx = await fixture();
  const first = await invite(ctx);
  const latest = await invite(ctx);
  await assert.rejects(access.enroll(db, first.token, ctx.identity), /revoked/);
  await assert.rejects(access.enroll(db, latest.token, ctx.other), /verified email/);
  const [a, b] = await Promise.all([access.enroll(db, latest.token, ctx.identity), access.enroll(db, latest.token, ctx.identity)]);
  assert.equal(a.id, b.id);
  assert.equal(await db.user.count({ where: { userId: ctx.identity.id } }), 0);
  assert.equal(await db.customerPortalMember.count({ where: { authUserId: ctx.identity.id } }), 1);
  login(ctx.identity, ctx.businessId);
  assert.match((await portal.manageCustomerPortalAction({}, form({ operation: "invite", record: ctx.partyId, hours: "72" }))).error, /administration/);
  assert.match((await portal.updatePortalProfileAction({}, form({ shop: ctx.businessId, displayName: "x".repeat(81) }))).error, /80/);
  assert.equal((await portal.updatePortalProfileAction({}, form({ shop: ctx.businessId, displayName: "Buyer" }))).message, "Profile saved.");
  assert.equal((await access.portalAccounts(db, ctx.identity))[0].displayName, "Buyer");
  assert.equal((await db.party.findUniqueOrThrow({ where: { id: ctx.partyId } })).name, "Fixture Customer A");
  staff(ctx);
  const pending = await invite(ctx);
  assert.equal((await portal.manageCustomerPortalAction({}, form({ operation: "revoke-member", record: a.id }))).message, "Customer access revoked.");
  await assert.rejects(access.enroll(db, pending.token, ctx.identity), /revoked/);
  assert.deepEqual(await access.portalAccounts(db, ctx.identity), []);
  const expired = await invite(ctx);
  await db.customerPortalInvite.updateMany({ where: { partyId: ctx.partyId, acceptedAt: null, revokedAt: null },
    data: { createdAt: new Date(Date.now() - 7200000), expiresAt: new Date(Date.now() - 3600000) } });
  await assert.rejects(access.enroll(db, expired.token, ctx.identity), /expired/);
});

test("an administrator can start portal enrollment from a customer without email and changing email revokes old access", async () => {
  const ctx = await fixture();
  const created = await parties.createPartyAction({ name: "Customer without email", type: "CUSTOMER" });
  assert.equal(created.errorMessage, null);
  const record = created.data;
  const saveEmail = (address, id = record.id) => portal.manageCustomerPortalAction({}, form({ operation: "save-email", record: id, email: address }));
  const createInvite = () => portal.manageCustomerPortalAction({}, form({ operation: "invite", record: record.id, hours: "24" }));
  assert.equal(record.email, null);
  assert.match((await createInvite()).error, /valid email/);
  assert.match((await saveEmail("bad-email")).error, /valid email/);
  assert.match((await saveEmail(ctx.identity.email, ctx.seed.businesses.b.customerId)).error, /not found/);
  assert.match((await saveEmail(ctx.identity.email, ctx.seed.businesses.a.supplierId)).error, /not found/);
  staff(ctx, "employee-a");
  assert.match((await saveEmail(ctx.identity.email)).error, /administration/);
  staff(ctx);
  assert.equal((await saveEmail(" " + ctx.identity.email.toUpperCase() + " ")).message, "Customer email saved.");
  const invited = await createInvite();
  const token = new URL(invited.url).hash.slice(1);
  const [one, two] = await Promise.all([saveEmail(ctx.identity.email), saveEmail(ctx.identity.email)]);
  assert.equal(one.error || two.error, undefined);
  const member = await access.enroll(db, token, ctx.identity);
  const pending = new URL((await createInvite()).url).hash.slice(1);

  const replacement = identity();
  assert.equal((await saveEmail(replacement.email)).message, "Customer email saved.");
  const changed = await db.party.findUniqueOrThrow({ where: { id: record.id } });
  assert.equal(changed.email, replacement.email);
  assert.equal(changed.name, record.name);
  assert.equal(changed.balance.toFixed(2), record.balance.toFixed(2));
  assert.ok((await db.customerPortalMember.findUniqueOrThrow({ where: { id: member.id } })).revokedAt);
  assert.equal(await db.customerPortalInvite.count({ where: { partyId: record.id, revokedAt: null } }), 0);
  assert.deepEqual(await access.portalAccounts(db, ctx.identity), []);
  await assert.rejects(access.readInvite(db, pending), /revoked/);

  const newToken = new URL((await createInvite()).url).hash.slice(1);
  await access.enroll(db, newToken, replacement);
  assert.equal((await parties.updatePartyAction({ id: record.id, email: ctx.identity.email })).errorMessage, null);
  assert.deepEqual(await access.portalAccounts(db, replacement), []);
  await assert.rejects(access.readInvite(db, token), /revoked/);
  await assert.rejects(access.readInvite(db, newToken), /revoked/);
});

test("published customer files and shipment queries scope both business and Party and omit internal fields", async () => {
  const ctx = await withInvoice();
  const otherInvoice = await issue(ctx, ctx.otherScope.partyId);
  await db.$transaction((tx) => invoice.setInvoicePublication(tx, ctx.businessId, otherInvoice.documentId, true, ctx.seed.users["owner-a"].id));
  await access.enroll(db, (await invite(ctx, ctx.otherScope.partyId)).token, ctx.other);
  const request = (doc, shop = ctx.businessId, pdf = false) => file.GET(new Request(
    "http://127.0.0.1:3000/portal/invoices/" + doc + "?shop=" + shop + (pdf ? "&download=pdf" : "")), { params: Promise.resolve({ documentId: doc }) });
  login(ctx.identity, ctx.businessId);
  const allowed = await request(ctx.documentId);
  assert.equal(allowed.status, 200);
  assert.match(allowed.headers.get("Cache-Control"), /private, no-store/);
  const html = await allowed.text();
  assert.match(html, /Fixture Customer A/);
  assert.doesNotMatch(html, /PRIVATE INTERNAL REMARK|Customer B|Supplier/);
  assert.equal((await request(otherInvoice.documentId, ctx.businessId, true)).status, 404);
  assert.equal((await request(ctx.documentId, ctx.seed.businesses.b.id)).status, 404);
  login(ctx.other, ctx.businessId);
  assert.equal((await request(ctx.documentId)).status, 404);
  const otherAccount = await access.requirePortalAccount(db, ctx.other, ctx.businessId);
  assert.equal((await read.readPortalInvoices(db, otherAccount, 1)).invoices[0].id, otherInvoice.documentId);
  const order = await db.fulfillmentOrder.create({ data: { businessId: ctx.businessId, customerId: ctx.partyId, warehouseId: ctx.warehouseId } });
  await db.warehousePackage.create({ data: { businessId: ctx.businessId, warehouseId: ctx.warehouseId,
    orderId: order.id, status: "SHIPPED", slipRevision: 1, shipment: { create: { carrier: "Fixture Carrier", tracking: "PORTAL-PRIVATE",
      shippedOn: new Date() } } } });
  assert.equal((await read.readPortalShipments(db, ctx, 1)).shipments[0].shipment.tracking, "PORTAL-PRIVATE");
  assert.equal((await read.readPortalShipments(db, ctx.otherScope, 1)).shipments.length, 0);
  assert.equal((await read.readPortalOrders(db, ctx.otherScope, 1)).warehouse.some(({ number }) => number === order.number), false);
  await db.$transaction((tx) => invoice.setInvoicePublication(tx, ctx.businessId, ctx.documentId, false, ctx.seed.users["owner-a"].id));
  login(ctx.identity, ctx.businessId);
  assert.equal((await request(ctx.documentId)).status, 404);
});

test("concurrent hosted checkout and replayed signed events post one exact receipt and scoped refund corrections", async () => {
  const ctx = await withInvoice();
  const fake = fakeGateway(ctx);
  const [a, b] = await Promise.all([start(ctx, fake), start(ctx, fake)]);
  assert.equal(a.attempt.id, b.attempt.id);
  assert.equal(fake.sessions.size, 1);
  assert.equal(await balance(ctx.saleId), "100.00");
  const original = await db.sale.findUniqueOrThrow({ where: { id: ctx.saleId } });
  const movements = await db.stockMovement.count({ where: { businessId: ctx.businessId } });
  const state = captured(a.state);
  fake.sessions.set(state.id, state);
  const event = providerId("evt_");
  assert.deepEqual(await Promise.all([send(ctx, fake, signed(state, undefined, event)),
    send(ctx, fake, signed(state, undefined, event)), send(ctx, fake, signed(state))]), [204, 204, 204]);
  assert.equal(await balance(ctx.saleId), "0.00");
  const receipts = await activity(ctx, "stripe:");
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].amount.toFixed(2), "100.00");
  assert.equal((await db.account.findUniqueOrThrow({ where: { id: receipts[0].debitAccountId } })).name, "Stripe Clearing");
  assert.equal(await db.stockMovement.count({ where: { businessId: ctx.businessId } }), movements);
  assert.equal((await db.sale.findUniqueOrThrow({ where: { id: ctx.saleId } })).status, original.status);
  const partial = { object: "refund", id: providerId("re_"), payment_intent: state.payment_intent, amount: 2500, currency: "inr", status: "succeeded" };
  assert.equal(await send(ctx, fake, signed(partial, "refund.created")), 204);
  assert.equal(await send(ctx, fake, signed(partial, "refund.updated")), 204);
  assert.equal(await balance(ctx.saleId), "25.00");
  assert.equal(await send(ctx, fake, signed({ ...partial, id: providerId("re_"), amount: 7500 }, "refund.updated")), 204);
  assert.equal(await balance(ctx.saleId), "100.00");
  assert.equal((await activity(ctx, "stripe-refund:")).length, 2);
  assert.equal((await db.portalPayment.findUniqueOrThrow({ where: { id: a.attempt.id } })).status, "REFUNDED");
});

test("bad signature, wrong mode, amount, currency, invoice, customer, and oversized webhook bodies do not post", async () => {
  const ctx = await withInvoice();
  const fake = fakeGateway(ctx);
  await access.enroll(db, (await invite(ctx, ctx.otherScope.partyId)).token, ctx.other);
  await assert.rejects(payments.beginPortalCheckout(db, merchant(ctx), fake.gateway, ctx.other, ctx.documentId), /unavailable/);
  assert.equal(fake.requests.length, 0);
  const { state } = await start(ctx, fake);
  const paid = captured(state);
  const requests = [
    signed(paid, undefined, undefined, { key: "whsec_wrong" }),
    signed(paid, undefined, undefined, { timestamp: 100 }),
    signed(paid, undefined, undefined, { livemode: true }),
    signed({ ...paid, amount_total: paid.amount_total - 1 }),
    signed({ ...paid, currency: "usd" }),
    signed({ ...paid, metadata: { ...paid.metadata, seed_portal_invoice: "another-invoice" } }),
    signed({ ...paid, client_reference_id: "another-attempt" }),
  ];
  for (const request of requests) assert.equal(await send(ctx, fake, request), 400);
  assert.equal(await send(ctx, fake, new Request("http://127.0.0.1:3000", { method: "POST", body: "a".repeat(262145) })), 413);
  assert.equal(await balance(ctx.saleId), "100.00");
  assert.equal((await activity(ctx, "stripe:")).length, 0);
});

test("cancel, pending, async failure and capture after an offline payment reflect provider state without overposting", async () => {
  const ctx = await withInvoice();
  const fake = fakeGateway(ctx);
  const first = await start(ctx, fake);
  const cancelled = await payments.reconcileCheckout(db, merchant(ctx), fake.gateway, first.attempt, true);
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(await balance(ctx.saleId), "100.00");
  const second = await start(ctx, fake);
  const pending = { ...second.state, status: "complete", payment_intent: providerId("pi_"), url: null };
  assert.equal(await send(ctx, fake, signed(pending)), 204);
  assert.equal((await db.portalPayment.findUniqueOrThrow({ where: { id: second.attempt.id } })).status, "PENDING");
  assert.equal(await send(ctx, fake, signed(pending, "checkout.session.async_payment_failed")), 204);
  assert.equal((await db.portalPayment.findUniqueOrThrow({ where: { id: second.attempt.id } })).status, "FAILED");
  const third = await start(ctx, fake);
  const thirdPaid = captured(third.state);
  staff(ctx);
  ok(await sales.recordCommercialPaymentAction({ warehouseId: ctx.warehouseId, documentId: ctx.saleId,
    document: "sale", amount: "70.00", operationId: randomUUID() }));
  assert.equal(await send(ctx, fake, signed(thirdPaid)), 204);
  assert.equal((await db.portalPayment.findUniqueOrThrow({ where: { id: third.attempt.id } })).status, "REVIEW");
  assert.equal(await balance(ctx.saleId), "30.00");
  assert.equal((await activity(ctx, "stripe:")).length, 0);
  const refund = { object: "refund", id: providerId("re_"), payment_intent: thirdPaid.payment_intent,
    amount: 7000, currency: "inr", status: "succeeded" };
  assert.equal(await send(ctx, fake, signed(refund, "refund.updated")), 204);
  assert.equal(await balance(ctx.saleId), "30.00");
  fake.sessions.set(thirdPaid.id, thirdPaid);
  const reconciled = await payments.reconcileCheckout(db, merchant(ctx), fake.gateway, third.attempt);
  assert.equal(reconciled.status, "PAID");
  assert.equal(await balance(ctx.saleId), "0.00");
  assert.equal((await activity(ctx, "stripe:")).length, 1);
  assert.equal((await activity(ctx, "stripe-refund:")).length, 1);
});

