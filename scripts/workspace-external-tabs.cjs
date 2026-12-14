const { execFileSync } = require("node:child_process");
const { X509Certificate, createHash } = require("node:crypto");
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:https");
const path = require("node:path");
const { verifyWorkspaceAuth } = require("./workspace-services.cjs");

const root = path.resolve(__dirname, "..");
const directory = path.join(root, ".workspace", "external-tabs-fixture");
const keyPath = path.join(directory, "localhost-key.pem");
const certPath = path.join(directory, "localhost-cert.pem");
const origin = "https://127.0.0.1:55441";
const appOrigin = "http://127.0.0.1:3000";

function configure() {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!existsSync(keyPath) && !existsSync(certPath)) {
    const gitOpenSSL = "C:/Program Files/Git/usr/bin/openssl.exe";
    const openssl = process.env.SEED_EXTERNAL_TAB_OPENSSL || (existsSync(gitOpenSSL) ? gitOpenSSL : "openssl");
    execFileSync(openssl, [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "90",
      "-keyout", keyPath, "-out", certPath, "-subj", "/CN=SEED loopback external tab",
      "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost",
    ], { windowsHide: true, stdio: "ignore" });
  }
  readFixture();
  const file = path.join(root, ".env");
  const lines = readFileSync(file, "utf8").split(/\r?\n/).filter((line) => !/^\s*SEED_EXTERNAL_TAB_LOCAL_FIXTURE\s*=/.test(line));
  writeFileSync(file, lines.join("\n").trimEnd() + "\n\nSEED_EXTERNAL_TAB_LOCAL_FIXTURE=1\n", { mode: 0o600 });
  console.log("Enabled the loopback HTTPS fixture in the ignored enhancement .env. Restart SEED to load it.");
}

function readFixture() {
  const cert = readFileSync(certPath);
  const key = readFileSync(keyPath);
  if (Date.parse(new X509Certificate(cert).validTo) <= Date.now()) throw new Error("The loopback certificate expired");
  return { cert, key };
}

function fingerprint() {
  const { cert } = readFixture();
  const publicKey = new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(publicKey).digest("base64");
}

function serve() {
  if (process.env.SEED_EXTERNAL_TAB_LOCAL_FIXTURE !== "1") throw new Error("Enable the loopback HTTPS fixture first");
  const fixture = createServer(readFixture(), (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    const requestPath = request.url;
    if (requestPath === "/redirect") {
      response.writeHead(302, { Location: "https://localhost:55441/embed" }).end();
      return;
    }
    if (request.method !== "GET" || !["/embed", "/blocked"].includes(requestPath)) {
      response.writeHead(404).end("Local test page unavailable");
      return;
    }
    const blocked = requestPath === "/blocked";
    response.setHeader("Content-Security-Policy", `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors ${blocked ? "'none'" : appOrigin}`);
    if (blocked) response.setHeader("X-Frame-Options", "DENY");
    const title = blocked ? "Framing refused by this site" : "Consenting external page";
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>${title}</title><style>body{font-family:system-ui;color:#172554;background:#eff6ff;margin:0;padding:1.25rem}h1{font-size:1.25rem}</style></head>
      <body><h1 id="external-page-proof">${title}</h1><p id="referrer-proof"></p><p id="sandbox-proof"></p><script>
      document.getElementById("referrer-proof").textContent = document.referrer ? "Referrer provided" : "No referrer";
      let blocked = false;
      try { void window.parent.document } catch { blocked = true }
      document.getElementById("sandbox-proof").textContent = blocked ? "Parent access blocked" : "Top-level page";
      </script></body></html>`);
  });
  fixture.on("error", () => {
    console.error("The HTTPS fixture could not bind port 55441.");
    process.exitCode = 1;
  });
  fixture.listen(55441, "127.0.0.1", () => console.log("HTTPS external tab fixture listening at " + origin));
}

async function main() {
  const command = process.argv[2];
  if (command === "fingerprint") { console.log(fingerprint()); return; }
  execFileSync(process.execPath, [path.join(__dirname, "workspace-services.cjs"), "verify"], { windowsHide: true, stdio: "ignore" });
  await verifyWorkspaceAuth();
  if (command === "configure") configure();
  else if (command === "serve") serve();
  else throw new Error("Use configure, fingerprint or serve");
}

main().catch(() => {
  console.error("External tab fixture setup failed. Check the isolated services, OpenSSL, and the two local certificate files.");
  process.exitCode = 1;
});
