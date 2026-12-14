const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { before, after, test } = require("node:test");
const { openWorkspaceDatabase } = require("../scripts/workspace-services.cjs");
const { seedWorkspaceFixtures } = require("../scripts/workspace-fixtures.cjs");
const { registerServerTsRuntime } = require("../scripts/server-ts-runtime.cjs");
const session = require("./action-context.cjs");

const approved = "https://reports.example.com";
const linkOnly = "https://docs.example.com";
const storedOrigins = process.env.SEED_EXTERNAL_TAB_ORIGINS;
const storedEmbeds = process.env.SEED_EXTERNAL_TAB_EMBED_ORIGINS;
const storedFixture = process.env.SEED_EXTERNAL_TAB_LOCAL_FIXTURE;
let hooks, actions, authorized, frame, open, db, appDb, fixture, businessId, warehouseId;
const routeContext = (id) => ({ params: Promise.resolve({ id }) });
const request = new Request("http://127.0.0.1:3000/external-tabs/example");
const input = (fields = {}) => ({
  businessId, requestId: randomUUID(), label: "External fixture report", destination: approved + "/report",
  mode: "EMBED", allMembers: true, memberIds: [], roles: [], ...fields,
});

before(async () => {
  db = await openWorkspaceDatabase();
  process.env.SEED_EXTERNAL_TAB_ORIGINS = approved + "," + linkOnly;
  process.env.SEED_EXTERNAL_TAB_EMBED_ORIGINS = approved;
  process.env.SEED_EXTERNAL_TAB_LOCAL_FIXTURE = "0";
  fixture = await seedWorkspaceFixtures(db, "external-tabs-" + randomUUID());
  businessId = fixture.businesses.a.id;
  warehouseId = "default:" + businessId;
  const context = path.join(__dirname, "action-context.cjs");
  hooks = registerServerTsRuntime({ "@/supabase/server": context, "next/headers": context, "next/cache": context });
  actions = require("../actions/external-tabs.ts");
  authorized = require("../lib/external-tabs/access.ts").getAuthorizedExternalTab;
  frame = require("../app/(main)/external-tabs/[id]/frame/route.ts").GET;
  open = require("../app/(main)/external-tabs/[id]/open/route.ts").GET;
  appDb = require("../prisma/client.ts").default;
});

function restore(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

after(async () => {
  restore("SEED_EXTERNAL_TAB_ORIGINS", storedOrigins);
  restore("SEED_EXTERNAL_TAB_EMBED_ORIGINS", storedEmbeds);
  restore("SEED_EXTERNAL_TAB_LOCAL_FIXTURE", storedFixture);
  await Promise.all([db?.$disconnect(), appDb?.$disconnect()]);
  hooks?.deregister();
});

function owner() { session.setSession(fixture.users["owner-a"].userId, businessId); }
function employee() { session.setSession(fixture.users["employee-a"].userId, businessId); }

async function create(fields = {}) {
  const result = await actions.saveExternalTabAction(input(fields));
  assert.equal(result.error, null);
  return result.data.id;
}

async function navigation(business = businessId) {
  const result = await actions.getExternalNavigationAction({ businessId: business });
  assert.equal(result.error, null);
  return result.data;
}

test("links and embeds share business membership, exact audiences and live warehouse permissions", async () => {
  owner();
  const member = await db.businessUser.findUniqueOrThrow({
    where: { businessId_userId: { businessId, userId: fixture.users["employee-a"].id } },
  });
  const privateTab = await create({ allMembers: false, roles: ["BUSINESS_OWNER"] });
  const employeeRole = await create({ allMembers: false, roles: ["EMPLOYEE"] });
  const selected = await create({ allMembers: false, roles: ["MANAGER"], memberIds: [member.id], warehouseId, capability: "PACK" });
  assert.equal((await authorized(privateTab)).id, privateTab);
  employee();
  assert.match((await actions.getExternalTabSettingsAction({ businessId })).error, /administrator/);
  assert.match((await actions.saveExternalTabAction(input())).error, /administrator/);
  assert.equal(await authorized(privateTab), null);
  assert.equal((await frame(request, routeContext(privateTab))).status, 404);
  assert.equal((await open(request, routeContext(privateTab))).status, 404);
  assert.ok((await navigation()).some((tab) => tab.id === employeeRole));
  assert.ok(!(await navigation()).some((tab) => tab.id === selected));
  await db.warehouseGrant.create({ data: { memberId: member.id, businessId, warehouseId, canView: true, canPack: true } });
  assert.ok((await navigation()).some((tab) => tab.id === selected));
  assert.equal((await authorized(selected)).id, selected);
  await db.warehouseGrant.update({ where: { warehouseId_memberId: { warehouseId, memberId: member.id } }, data: { canPack: false } });
  assert.equal(await authorized(selected), null);
  assert.equal((await frame(request, routeContext(selected))).status, 404);

  const foreign = fixture.businesses.b.id;
  session.setSession(fixture.users["owner-b"].userId, foreign);
  assert.equal(await authorized(employeeRole), null);
  assert.equal((await open(request, routeContext(privateTab))).status, 404);
  assert.match((await actions.changeExternalTabAction({ businessId: foreign, id: privateTab, revision: 1, change: "DISABLE" })).error, /access denied/);
  assert.match((await actions.getExternalNavigationAction({ businessId })).error, /authorized business/);
  session.setSession(undefined, businessId);
  assert.equal((await frame(request, routeContext(privateTab))).status, 404);
  employee();
  await db.businessUser.update({ where: { id: member.id }, data: { isActive: false } });
  assert.equal(await authorized(employeeRole), null);
  await db.businessUser.update({ where: { id: member.id }, data: { isActive: true } });
});

test("HTTPS allowlists reject unsafe input and immediately remove revoked destinations from access", async () => {
  owner();
  for (const url of [
    "javascript:alert(1)", "data:text/html,x", "//reports.example.com", "http://reports.example.com",
    "https:///reports.example.com", "https://employee:secret@reports.example.com/report", "https://reports.example.com.attacker.org",
    "https://127.0.0.1:55441/embed", "https://10.1.1.1", "https://portal.internal", "https://[::1]",
    "https://reports.example.com/report?session=fixture", "https://reports.example.com/#token",
    "https://reports.example.com\\foo", "https://reports.example.com/%xy", "https://reports.example.com:99999",
  ]) assert.equal((await actions.saveExternalTabAction(input({ destination: url }))).data, null, url);
  assert.match((await actions.saveExternalTabAction(input({ destination: linkOnly }))).error, /approved for links only/);
  assert.match((await actions.saveExternalTabAction(input({ allMembers: false }))).error, /Select a role or a named member/);
  assert.match((await actions.saveExternalTabAction(input({ warehouseId }))).error, /both a warehouse/);
  assert.match((await actions.saveExternalTabAction(input({ warehouseId: "default:" + fixture.businesses.b.id, capability: "VIEW" }))).error, /Warehouse not found/);
  const foreignMember = await db.businessUser.findFirstOrThrow({ where: { businessId: fixture.businesses.b.id } });
  assert.match((await actions.saveExternalTabAction(input({ allMembers: false, memberIds: [foreignMember.id] }))).error, /unavailable in this business/);
  const tab = await create();
  process.env.SEED_EXTERNAL_TAB_EMBED_ORIGINS = "";
  try {
    assert.ok(!(await navigation()).some((row) => row.id === tab));
    assert.equal((await frame(request, routeContext(tab))).status, 404);
    assert.equal((await open(request, routeContext(tab))).status, 404);
  } finally { process.env.SEED_EXTERNAL_TAB_EMBED_ORIGINS = approved; }
});

test("the authenticated frame is origin-pinned and sandboxed, and the external redirect carries only the saved URL", async () => {
  owner();
  const id = await create({ label: 'View <admin> "&"', destination: approved + "/policy" });
  const res = await frame(request, routeContext(id));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Security-Policy"), /frame-src https:\/\/reports\.example\.com;/);
  assert.match(res.headers.get("Content-Security-Policy"), /frame-ancestors 'self'/);
  assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
  assert.match(res.headers.get("Cache-Control"), /no-store/);
  assert.match(res.headers.get("Permissions-Policy"), /camera=\(\)/);
  const html = await res.text();
  assert.match(html, /sandbox="allow-scripts"/);
  assert.match(html, /referrerpolicy="no-referrer"/);
  assert.match(html, /View &lt;admin&gt; &quot;&amp;&quot;/);
  assert.doesNotMatch(html, /<admin>|allow-same-origin|allow-popups/);
  const redirect = await open(new Request(request.url + "?session=should-not-leak"), routeContext(id));
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("Location"), approved + "/policy");
  assert.equal(redirect.headers.get("Referrer-Policy"), "no-referrer");
  assert.match(redirect.headers.get("Cache-Control"), /no-store/);

  const link = await create({ mode: "LINK", destination: linkOnly + "/guide" });
  assert.equal((await frame(request, routeContext(link))).status, 404);
  assert.equal((await open(request, routeContext(link))).headers.get("Location"), linkOnly + "/guide");
  assert.ok((await navigation()).every((row) => !("destination" in row)));
});

test("duplicate creation, concurrent moves, edits, disabling and removal keep navigation consistent", async () => {
  owner();
  const values = input({ label: "Move first" });
  const [first, duplicate] = await Promise.all([actions.saveExternalTabAction(values), actions.saveExternalTabAction(values)]);
  assert.equal(first.error, null);
  assert.deepEqual(first.data, duplicate.data);
  const a = first.data.id;
  const b = await create({ label: "Move second" });
  const c = await create({ label: "Move third" });
  const readOrder = async () => (await navigation()).filter((row) => [a, b, c].includes(row.id)).map((row) => row.id);
  assert.deepEqual(await readOrder(), [a, b, c]);
  const move = { businessId, id: c, revision: 1, change: "UP" };
  const [one, two] = await Promise.all([actions.changeExternalTabAction(move), actions.changeExternalTabAction(move)]);
  assert.equal([one, two].filter((row) => row.data).length, 1);
  assert.match([one, two].find((row) => row.error).error, /tab changed/);
  assert.deepEqual(await readOrder(), [a, c, b]);
  assert.equal((await actions.saveExternalTabAction(input({ id: c, revision: 2, label: "Updated label" }))).error, null);
  assert.equal((await navigation()).find((row) => row.id === c).label, "Updated label");
  async function status(id, revision, change) {
    assert.equal((await actions.changeExternalTabAction({ businessId, id, revision, change })).error, null);
  }
  await status(c, 3, "DISABLE");
  assert.deepEqual(await readOrder(), [a, b]);
  assert.equal((await open(request, routeContext(c))).status, 404);
  await status(c, 4, "ENABLE");
  assert.deepEqual(await readOrder(), [a, c, b]);
  await status(c, 5, "REMOVE");
  assert.deepEqual(await readOrder(), [a, b]);
  const retained = await db.externalTab.findUniqueOrThrow({ where: { id: c } });
  assert.ok(retained.removedAt);
  assert.equal(retained.enabled, false);
  assert.equal((await frame(request, routeContext(c))).status, 404);
});
