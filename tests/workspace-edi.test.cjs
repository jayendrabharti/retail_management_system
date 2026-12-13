/* eslint-disable @typescript-eslint/no-require-imports -- Install the test session hooks before loading the server actions. */
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const path = require("node:path");
const { before, after, test } = require("node:test");
const { promisify } = require("node:util");
const { openWorkspaceDatabase } = require("../scripts/workspace-services.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const session = require("./action-context.cjs");
const fixtureOrder = require("./fixtures/edi-order.json");

const run = promisify(execFile);
const workspace = path.resolve(__dirname, "..");
let db, appDb, hooks, actions, docs, packing, download, durable, handlers;

before(async () => {
  process.env.SEED_EDI_TEST_ENABLED = "1";
  db = await openWorkspaceDatabase();
  const mock = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({ "@/supabase/server": mock, "next/headers": mock, "next/cache": mock });
  appDb = require("../prisma/client.ts").default;
  actions = require("../actions/edi.ts");
  docs = require("../actions/documents.ts");
  packing = require("../actions/packing.ts");
  download = require("../app/(main)/settings/edi/[partnerId]/raw/[messageId]/route.ts").GET;
  durable = require("../lib/integration-worker.ts");
  handlers = require("../lib/edi/worker.ts").ediHandlers;
});
after(async () => {
  await Promise.all([db?.$disconnect(), appDb?.$disconnect()]);
  hooks?.deregister();
});

function ok(result) { assert.equal(result.error, null); return result.data; }
const worker = (businessId) => run(process.execPath, ["scripts/edi-worker.cjs", "--once", "--business", businessId], {
  cwd: workspace, timeout: 30_000,
});
const get = (id) => db.ediMessage.findUniqueOrThrow({ where: { id }, include: { history: true, receipt: true } });
const dispatch = (context, messageId) => actions.approveEdiOutboundAction({ ...context.scope, messageId });
const inbound = (context, input = fixtureOrder, selected) => actions.importEdiFixtureAction({
  ...context.scope, raw: typeof input === "string" ? input : JSON.stringify(input), selected,
});
const preview = async (context, source, sourceId) => ok(await actions.previewEdiOutboundAction({
  ...context.scope, requestId: randomUUID(), source, sourceId,
}));

async function setup({ mapped = true, active = true } = {}) {
  const fixture = await seedWorkspaceFixtures(db, "edi-" + randomUUID());
  const { id: businessId, customerId, supplierId, productId } = fixture.businesses.a;
  const warehouseId = "default:" + businessId;
  session.setSession(fixture.users["owner-a"].userId, businessId);
  const partner = ok(await actions.createEdiPartnerAction({ businessId, warehouseId, customerId, vendorId: supplierId,
    name: "EDI contract fixture", senderId: "SEED-TEST", receiverId: "3PL-TEST", locationCode: "DC-01", ackSeconds: 60 }));
  const scope = { businessId, partnerId: partner.id };
  const items = [{ externalSku: "PARTNER-SKU", productId }];
  if (mapped) ok(await actions.saveEdiMappingAction({ ...scope, expectedVersion: 1, items }));
  if (active) ok(await actions.setEdiPartnerPausedAction({ ...scope, paused: false }));
  return { fixture, businessId, warehouseId, scope, customerId, supplierId, productId, items };
}

async function transactions(context) {
  return db.transaction.count({ where: { businessId: context.businessId } });
}
async function imported(context) {
  const { id } = ok(await inbound(context));
  await worker(context.businessId);
  const row = await get(id);
  assert.equal(row.state, "APPLIED");
  return row;
}
const stock = (context) => db.inventory.findUniqueOrThrow({ where: { productId_warehouseId: {
  productId: context.productId, warehouseId: context.warehouseId,
} } });
function echo(raw, change) {
  const document = JSON.parse(raw);
  return { ...document, sender: document.receiver, receiver: document.sender, ...change };
}
async function ship(context, saleId) {
  const item = await db.saleItem.findFirstOrThrow({ where: { saleId }, include: { fulfillmentLine: true } });
  const parcel = await packing.createWarehousePackageAction({ warehouseId: context.warehouseId, orderId: item.fulfillmentLine.orderId,
    lines: [{ lineId: item.fulfillmentLine.id, quantity: 2 }], operationId: randomUUID() });
  assert.equal(parcel.error, null);
  for (const data of [{ change: "pack" }, { change: "ship", shippedOn: "2026-12-05", carrier: "Fixture courier", tracking: "E-123" }]) {
    const response = await packing.updateWarehousePackageAction({ ...data, warehouseId: context.warehouseId, packageId: parcel.id, operationId: randomUUID() });
    assert.equal(response.error, null);
  }
  return parcel.id;
}

test("one allocation and one receivable across duplicate controls, two worker processes and different controls", async () => {
  const context = await setup({ active: false });
  const beforeStock = await stock(context);
  const beforeLedger = await transactions(context);
  const simultaneous = await Promise.all([inbound(context), inbound(context), inbound(context, { ...fixtureOrder, controlId: "REISSUE-01" })]);
  const [original, retry, another] = simultaneous.map(ok);
  assert.equal(original.id, retry.id);
  await worker(context.businessId);
  assert.equal((await get(original.id)).state, "QUEUED");
  ok(await actions.setEdiPartnerPausedAction({ ...context.scope, paused: false }));
  await Promise.all([worker(context.businessId), worker(context.businessId)]);
  const applied = await get(original.id);
  const duplicate = await get(another.id);
  assert.deepEqual(new Set([applied.state, duplicate.state]), new Set(["DUPLICATE", "APPLIED"]));
  assert.equal(applied.saleId, duplicate.saleId);
  const sale = await db.sale.findUniqueOrThrow({ where: { id: applied.saleId }, include: { items: { include: { fulfillmentLine: true } } } });
  assert.equal(sale.totalAmount.toFixed(2), "40.87");
  assert.equal(sale.discountAmount.toFixed(2), "2.50");
  assert.equal(sale.taxAmount.toFixed(2), "3.37");
  assert.equal(sale.items[0].fulfillmentLine.allocated, 2);
  assert.equal((await stock(context)).quantity, beforeStock.quantity);
  assert.equal((await stock(context)).reservedQty, beforeStock.reservedQty + 2);
  assert.equal(await db.integrationEvent.count({ where: {
    businessId: context.businessId, orderId: sale.items[0].fulfillmentLine.orderId, type: "order.confirmed",
  } }), 1);
  assert.equal(await transactions(context), beforeLedger + 1);
  assert.match((await inbound(context, { ...fixtureOrder, date: "2026-12-04" })).error, /control ID/i);
  const conflict = ok(await inbound(context, { ...fixtureOrder, controlId: "CHANGED-01", date: "2026-12-04" }));
  await worker(context.businessId);
  assert.equal((await get(conflict.id)).code, "DOCUMENT_CONFLICT");
  assert.equal(await transactions(context), beforeLedger + 1);

  const outgoing = await preview(context, "SALE", sale.id);
  const saved = await get(outgoing.id);
  const wire = JSON.parse(saved.raw);
  assert.equal(wire.orderReference, "PO-0001");
  assert.match(wire.documentId, /^SALE-/);
  assert.deepEqual(wire.lines.map(({ sku, quantity, subtotal, discount, tax }) => ({ sku, quantity, subtotal, discount, tax })),
    [{ sku: "PARTNER-SKU", quantity: 2, subtotal: "40.00", discount: "2.50", tax: "3.37" }]);
  assert.equal(wire.totals.total, fixtureOrder.totals.total);
  assert.equal((await preview(context, "SALE", sale.id)).id, outgoing.id);
  await Promise.all([dispatch(context, outgoing.id), dispatch(context, outgoing.id)]).then((rows) => rows.forEach(ok));
  await worker(context.businessId);
  assert.equal((await get(outgoing.id)).receipt.transmissions, 1);
});

test("invalid syntax, totals, and partially mapped orders commit no business effects; repair keeps the original mapping version", async () => {
  const context = await setup({ mapped: false });
  const beforeStock = await stock(context);
  const beforeLedger = await transactions(context);
  const order = ok(await inbound(context));
  const malformed = ok(await inbound(context, "{ truncated fixture"));
  const invalidLine = { ...fixtureOrder, controlId: "BAD-LINE", documentId: "PO-BAD-LINE",
    lines: [{ ...fixtureOrder.lines[0], quantity: 0 }] };
  const invalidLineMessage = ok(await inbound(context, invalidLine));
  const invalidTotal = ok(await inbound(context, { ...fixtureOrder, documentId: "PO-BAD", controlId: "INVALID-TOTAL",
    totals: { ...fixtureOrder.totals, total: "40.88" } }));
  await worker(context.businessId);
  assert.equal((await get(order.id)).code, "UNKNOWN_SKU");
  assert.equal((await get(malformed.id)).code, "INVALID_FORMAT");
  const invalid = await get(invalidLineMessage.id);
  assert.equal(invalid.code, "INVALID_FORMAT");
  assert.equal(invalid.documentRef, invalidLine.documentId);
  assert.equal(invalid.controlId, invalidLine.controlId);
  assert.match((await inbound(context, { ...invalidLine, lines: fixtureOrder.lines })).error, /control ID/i);
  assert.match((await actions.replayEdiMessageAction({ ...context.scope, messageId: malformed.id })).error, /fresh control ID/);
  const foreignSku = await actions.saveEdiMappingAction({ ...context.scope, expectedVersion: 1,
    items: [{ externalSku: "BAD", productId: context.fixture.businesses.b.productId }] });
  assert.match(foreignSku.error, /missing/i);
  ok(await actions.saveEdiMappingAction({ ...context.scope, expectedVersion: 1, items: context.items }));
  const partial = ok(await inbound(context, { ...fixtureOrder, documentId: "PO-PARTIAL", controlId: "PARTIAL-02", lines: [
    fixtureOrder.lines[0], { ...fixtureOrder.lines[0], sku: "UNMAPPED", lineId: "20" },
  ] }));
  ok(await actions.replayEdiMessageAction({ ...context.scope, messageId: invalidTotal.id, useLatestMapping: true }));
  await worker(context.businessId);
  assert.equal((await get(invalidTotal.id)).code, "TOTALS");
  assert.equal((await get(partial.id)).code, "UNKNOWN_SKU");
  assert.equal(await transactions(context), beforeLedger);
  assert.equal((await stock(context)).reservedQty, beforeStock.reservedQty);
  assert.equal(await db.ediMessage.count({ where: { partnerId: context.scope.partnerId, saleId: { not: null } } }), 0);
  ok(await actions.replayEdiMessageAction({ ...context.scope, messageId: order.id, useLatestMapping: true }));
  await worker(context.businessId);
  const repaired = await get(order.id);
  assert.equal(repaired.controlId, fixtureOrder.controlId);
  assert.equal(repaired.mappingVersion, 1);
  assert.equal(repaired.processVersion, 2);
  assert.equal(repaired.state, "APPLIED");
  assert.deepEqual(new Set(repaired.history.map((row) => row.version)), new Set([1, 2]));
});

test("a failed ledger post rolls back the sale and stock allocation before each retry", async () => {
  const context = await setup();
  const beforeStock = await stock(context);
  const beforeLedger = await transactions(context);
  const revenue = await db.account.create({ data: { businessId: context.businessId,
    name: "Sales Revenue", accountType: "REVENUE", isActive: false } });
  const { id } = ok(await inbound(context));
  for (let attempt = 1; attempt <= 4; attempt++) {
    await worker(context.businessId);
    assert.equal(await db.sale.count({ where: { businessId: context.businessId } }), 0);
    assert.equal((await stock(context)).reservedQty, beforeStock.reservedQty);
    assert.equal(await transactions(context), beforeLedger);
    if (attempt < 4) {
      const job = await db.integrationJob.findFirstOrThrow({ where: { queueId: context.scope.partnerId, kind: "EDI_IMPORT" } });
      assert.equal(job.status, "READY");
      assert.equal(job.resultCode, "WORK_RETRY");
      await db.integrationJob.update({ where: { id: job.id }, data: { nextRunAt: new Date(Date.now() - 1000) } });
    }
  }
  assert.equal((await get(id)).code, "WORK_FAILED");
  await db.account.update({ where: { id: revenue.id }, data: { isActive: true } });
  ok(await actions.replayEdiMessageAction({ ...context.scope, messageId: id }));
  await worker(context.businessId);
  const recovered = await get(id);
  assert.equal(recovered.state, "APPLIED");
  assert.equal(recovered.controlId, fixtureOrder.controlId);
  assert.equal(await db.sale.count({ where: { businessId: context.businessId } }), 1);
  assert.equal((await stock(context)).reservedQty, beforeStock.reservedQty + 2);
  assert.equal(await transactions(context), beforeLedger + 1);
});

test("purchase, immutable invoice, shipment and status round-trip with source links and no inbound postings", async () => {
  const context = await setup();
  const importedOrder = await imported(context);
  const source = { kind: "INVOICE", sourceType: "SALE", sourceId: importedOrder.saleId, warehouseId: context.warehouseId };
  const view = ok(await docs.getDocumentSourceAction(source));
  const invoice = ok(await docs.issueDocumentAction({ ...source, operationId: randomUUID(), sourceVersion: view.sourceVersion,
    templateId: null, templateVersion: 1 }));
  const parcel = await ship(context, importedOrder.saleId);
  const purchase = await db.purchase.create({ data: { businessId: context.businessId, partyId: context.supplierId,
    purchaseDate: new Date("2026-12-05T00:00:00Z"), subtotal: 11, totalAmount: 11,
    items: { create: [{ productId: context.productId, quantity: 1, unitPrice: 11, totalPrice: 11 }] } } });
  const outgoingPurchase = await preview(context, "PURCHASE", purchase.id);
  const rawPurchase = JSON.parse((await get(outgoingPurchase.id)).raw);
  assert.equal(rawPurchase.kind, "ORDER");
  assert.equal(rawPurchase.documentId, `PURCHASE-${purchase.purchaseNumber}`);
  assert.equal(rawPurchase.totals.total, "11.00");
  ok(await dispatch(context, outgoingPurchase.id));
  const beforeLedger = await transactions(context);
  const beforeStock = await stock(context);
  for (const [kind, id] of [["INVOICE", invoice.id], ["SHIPMENT", parcel], ["STATUS", parcel]]) {
    const outgoing = await preview(context, kind, id);
    ok(await dispatch(context, outgoing.id));
    await worker(context.businessId);
    const sent = await get(outgoing.id);
    assert.equal(sent.state, "AWAITING_ACK");
    const wire = JSON.parse(sent.raw);
    assert.equal(wire.kind, kind);
    assert.equal(wire.lines[0].quantity, 2);
    assert.equal(wire.lines[0].sku, "PARTNER-SKU");
    if (kind === "INVOICE") assert.equal(wire.totals.total, "40.87");
    else assert.equal(wire.shipment.tracking, "E-123");
    if (kind === "INVOICE") {
      for (const [controlId, changes] of [["WRONG-INVOICE", { documentId: "A-DIFFERENT-INVOICE" }],
        ["WRONG-LINE", { lines: [{ ...wire.lines[0], lineId: "other-line" }] }]]) {
        const wrong = ok(await inbound(context, echo(sent.raw, { controlId, ...changes }), { source: kind, sourceId: id }));
        await worker(context.businessId);
        assert.equal((await get(wrong.id)).code, "SOURCE_MISMATCH");
      }
    }
    if (kind === "STATUS") {
      const parcelLine = await db.warehousePackageItem.findFirstOrThrow({ where: { packageId: parcel } });
      const delivered = await packing.updateWarehousePackageAction({ warehouseId: context.warehouseId, packageId: parcel,
        operationId: randomUUID(), change: "deliver", deliveredOn: "2026-12-06", lines: [{ lineId: parcelLine.lineId, quantity: 2 }] });
      assert.equal(delivered.error, null);
      ok(await actions.saveEdiMappingAction({ ...context.scope, expectedVersion: 2,
        items: [{ externalSku: "PARTNER-SKU-V2", productId: context.productId }] }));
    }
    const back = ok(await inbound(context, echo(sent.raw, { controlId: "ECHO-" + kind }), { source: kind, sourceId: id }));
    await worker(context.businessId);
    const match = await get(back.id);
    assert.equal(match.code, "MATCHED");
    assert.equal(match.documentRef, sent.documentRef);
    assert.equal(kind === "INVOICE" ? match.invoiceId : match.packageId, id);
    assert.deepEqual(match.summary, sent.summary);
    if (kind === "STATUS") {
      assert.equal(match.mappingVersion, 3);
      assert.equal(match.processVersion, 2);
      assert.ok(match.history.some((row) => row.relatedId === sent.id));
    }
  }
  assert.equal((await get(outgoingPurchase.id)).state, "AWAITING_ACK");
  const next = await preview(context, "STATUS", parcel);
  const wire = JSON.parse((await get(next.id)).raw);
  assert.match(wire.documentId, /-STATUS-DELIVERED$/);
  assert.equal(wire.shipment.status, "DELIVERED");
  assert.equal(wire.lines[0].quantity, 2);
  const echoDelivery = ok(await inbound(context, echo(JSON.stringify(wire), { controlId: "ECHO-DELIVERY" }), { source: "STATUS", sourceId: parcel }));
  await worker(context.businessId);
  assert.equal((await get(echoDelivery.id)).code, "MATCHED");
  assert.equal(await transactions(context), beforeLedger);
  assert.equal((await stock(context)).quantity, beforeStock.quantity);
  assert.equal((await stock(context)).reservedQty, beforeStock.reservedQty);
});

test("lease recovery, deadline, replay, receipt deduplication and acknowledgment keep history and identity", async () => {
  const context = await setup();
  const sale = await imported(context);
  const outgoing = await preview(context, "SALE", sale.saleId);
  ok(await dispatch(context, outgoing.id));
  const claim = await durable.claimIntegrationJob(db, handlers, context.businessId);
  assert.equal(typeof claim, "object");
  const past = new Date(Date.now() - 86_400_000);
  await db.integrationJob.update({ where: { id: claim.id }, data: { leaseUntil: past } });
  await worker(context.businessId);
  assert.equal((await db.integrationJobAttempt.findUniqueOrThrow({ where: { id: claim.token } })).status, "LEASE_EXPIRED");
  await db.integrationJob.update({ where: { id: claim.id }, data: { nextRunAt: past } });
  await worker(context.businessId);
  const sent = await get(outgoing.id);
  assert.equal(sent.state, "AWAITING_ACK");
  await db.ediMessage.update({ where: { id: outgoing.id }, data: { ackDueAt: past } });
  await db.integrationJob.updateMany({ where: { queueId: context.scope.partnerId, kind: "EDI_ACK_DEADLINE" }, data: { nextRunAt: past } });
  await worker(context.businessId);
  assert.equal((await get(outgoing.id)).state, "ACK_TIMEOUT");
  const exceptions = ok(await actions.getEdiWorkspaceAction({ ...context.scope, exceptionsOnly: true }));
  assert.deepEqual(exceptions.messages.map(({ id }) => id), [outgoing.id]);
  ok(await actions.replayEdiMessageAction({ ...context.scope, messageId: outgoing.id }));
  await worker(context.businessId);
  const retry = await get(outgoing.id);
  assert.equal(retry.controlId, sent.controlId);
  assert.equal(retry.digest, sent.digest);
  assert.equal(retry.receipt.transmissions, 2);
  assert.equal(await db.ediFixtureReceipt.count({ where: { messageId: outgoing.id } }), 1);
  const invalid = ok(await inbound(context, { format: fixtureOrder.format, kind: "ACK", controlId: "ACK-WRONG",
    documentId: "ACK-WRONG", sender: "3PL-TEST", receiver: "SEED-TEST", originalControlId: sent.controlId,
    originalDigest: "0".repeat(64), disposition: "ACCEPTED" }));
  const ackId = ok(await actions.createFixtureAckAction({ ...context.scope, messageId: outgoing.id, disposition: "ACCEPTED" })).id;
  assert.equal(ok(await actions.createFixtureAckAction({ ...context.scope, messageId: outgoing.id, disposition: "ACCEPTED" })).id, ackId);
  await worker(context.businessId);
  assert.equal((await get(invalid.id)).code, "ACK_REFERENCE");
  const final = await get(outgoing.id);
  assert.equal(final.state, "ACKNOWLEDGED");
  assert.equal(final.receipt.transmissions, 2);
  assert.equal(ok(await actions.createFixtureAckAction({ ...context.scope, messageId: outgoing.id, disposition: "ACCEPTED" })).id, ackId);
  assert.ok(final.history.some((row) => row.code === "ACK_TIMEOUT"));
  assert.ok(final.history.some((row) => row.code === "ACKNOWLEDGED" && row.relatedId === ackId));
});

test("foreign business, staff and expired raw downloads are denied and original records remain", async () => {
  const context = await setup();
  const row = await imported(context);
  const request = new Request("http://localhost/settings/edi");
  const route = { params: Promise.resolve({ partnerId: context.scope.partnerId, messageId: row.id }) };
  const raw = await download(request, route);
  assert.equal(raw.status, 200);
  assert.match(raw.headers.get("cache-control"), /no-store/);
  assert.match(raw.headers.get("content-disposition"), /attachment/);
  assert.equal(await raw.text(), JSON.stringify(fixtureOrder));
  const foreign = context.fixture.businesses.b.id;
  session.setSession(context.fixture.users["owner-b"].userId, foreign);
  assert.equal((await download(request, route)).status, 404);
  assert.match((await actions.getEdiMessageAction({ businessId: foreign, partnerId: context.scope.partnerId, messageId: row.id })).error, /unavailable/);
  assert.match((await actions.setEdiPartnerPausedAction({ businessId: foreign, partnerId: context.scope.partnerId, paused: true })).error, /unavailable/);
  session.setSession(context.fixture.users["employee-a"].userId, context.businessId);
  assert.equal((await download(request, route)).status, 404);
  assert.match((await actions.getEdiWorkspaceAction({ businessId: context.businessId })).error, /administrator/);
  session.setSession(context.fixture.users["owner-a"].userId, context.businessId);
  const alternateCustomer = await db.party.create({ data: { businessId: context.businessId, type: "CUSTOMER", name: "Another fixture customer" } });
  await db.sale.update({ where: { id: row.saleId }, data: { partyId: alternateCustomer.id } });
  assert.equal((await download(request, route)).status, 404);
  assert.match((await actions.getEdiMessageAction({ ...context.scope, messageId: row.id })).error, /unavailable/);
  assert.equal(ok(await actions.getEdiWorkspaceAction(context.scope)).messages.length, 0);
  await db.sale.update({ where: { id: row.saleId }, data: { partyId: context.customerId } });
  await db.ediMessage.update({ where: { id: row.id }, data: { rawExpiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await download(request, route)).status, 410);
  await worker(context.businessId);
  const expired = await get(row.id);
  assert.equal(expired.raw, null);
  assert.equal(expired.summary.totals.total, "40.87");
  assert.equal(expired.digest, row.digest);
  assert.equal(expired.saleId, row.saleId);
  assert.equal(await db.sale.count({ where: { id: row.saleId } }), 1);
});
