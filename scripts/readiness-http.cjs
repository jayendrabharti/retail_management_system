const assert = require("node:assert/strict");

const routes = [
  ["/login", 200],
  ["/staff", 200],
  ["/portal", 200],
  ["/api/health/live", 200, "ok"],
  ["/api/health/ready", 200, "ready"],
  ["/inventory/export", 401],
  ["/analytics/export?target=SALE", 401],
  ["/inventory/packing/readiness-missing/slip/1?download=pdf", 401],
  ["/bills/documents/readiness-missing?download=pdf", 401],
  ["/bills/channels/readiness-channel/exports/readiness-job", 401],
  ["/settings/edi/readiness-partner/raw/readiness-message", 401],
  ["/external-tabs/readiness-tab/frame", 401],
  ["/api/native/v1/warehouse", 401],
  ["/portal/invoices/readiness-missing?shop=readiness-missing&download=pdf", 404],
];

async function main() {
  const base = new URL(process.argv[2] ?? "http://127.0.0.1:3000");
  const readiness = process.argv[3];
  assert(base.protocol === "http:" && base.hostname === "127.0.0.1" &&
    base.pathname === "/" && !base.username && !base.password && !base.search && !base.hash,
    "Use a loopback HTTP origin for the workspace probes");
  assert(!readiness || readiness === "--unready", "Use --unready when probing an incomplete database");
  for (const [route, defaultStatus, defaultHealth] of routes) {
    const unready = readiness === "--unready" && route === "/api/health/ready";
    const status = unready ? 503 : defaultStatus;
    const expectedHealth = unready ? "unavailable" : defaultHealth;
    const response = await fetch(new URL(route, base), { signal: AbortSignal.timeout(10000), redirect: "manual" });
    assert.equal(response.status, status, route);
    if (status >= 400 && !expectedHealth) {
      assert.match(response.headers.get("cache-control") ?? "", /\bprivate\b.*\bno-store\b/, route);
      assert.equal(response.headers.get("content-disposition"), null, route);
      assert.doesNotMatch(response.headers.get("content-type") ?? "", /text\/csv|application\/pdf/, route);
    }
    if (expectedHealth) {
      assert.equal(response.headers.get("cache-control"), "no-store", route);
      assert.deepEqual(await response.json(), { status: expectedHealth }, route);
    } else {
      await response.body?.cancel();
    }
    console.log(`${response.status} ${route}`);
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
