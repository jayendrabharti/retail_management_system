const { createHmac, timingSafeEqual } = require("node:crypto");
const { createServer } = require("node:http");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { receiverSecretFile } = require("./workspace-webhooks.cjs");

function verifySignature(headers, body, secret) {
  const id = headers["seed-event-id"];
  const timestamp = headers["seed-timestamp"];
  const signature = headers["seed-signature"];
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)
      || typeof timestamp !== "string" || !/^\d{10}$/.test(timestamp)
      || Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300
      || typeof signature !== "string" || !/^v1=[a-f0-9]{64}$/.test(signature)) return null;
  const expected = createHmac("sha256", secret).update(`${id}.${timestamp}.`).update(body).digest();
  return timingSafeEqual(Buffer.from(signature.slice(3), "hex"), expected) ? id : null;
}

function createReceiver(secret, directory) {
  const retrySeen = new Set();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return createServer({ requestTimeout: 4000, headersTimeout: 2000 }, async (request, response) => {
    const reply = (status) => { response.statusCode = status; response.end(); };
    if (request.method !== "POST" || !["/webhook", "/retry", "/fail", "/redirect"].includes(request.url)) return reply(404);
    let size = 0;
    const chunks = [];
    try {
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 16_384) { request.destroy(); return; }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      const id = verifySignature(request.headers, body, secret);
      if (!id) return reply(401);
      const event = JSON.parse(body.toString("utf8"));
      if (event.id !== id || event.version !== 1) return reply(400);
      if (request.url === "/redirect") {
        response.setHeader("Location", "/webhook");
        return reply(307);
      }
      if (request.url === "/fail") return reply(503);
      if (request.url === "/retry" && !retrySeen.has(id)) {
        retrySeen.add(id);
        return reply(503);
      }
      // Exclusive creation is the sample's durable effect and deduplication record.
      try { writeFileSync(path.join(directory, id + ".json"), JSON.stringify(event) + "\n", { mode: 0o600, flag: "wx" }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
      return reply(204);
    } catch { return reply(500); }
  });
}

if (require.main === module) {
  try {
    const secret = (process.env.SEED_WEBHOOK_RECEIVER_SECRET || readFileSync(receiverSecretFile, "utf8")).trim();
    if (!/^[a-zA-Z0-9_-]{43,128}$/.test(secret)) throw new Error();
    const server = createReceiver(secret, path.join(path.dirname(receiverSecretFile), "webhook-receiver-events"));
    server.on("error", () => { console.error("The local receiver could not bind port 55440."); process.exitCode = 1; });
    server.listen(55440, "127.0.0.1", () => console.log("Local signed webhook receiver listening on 127.0.0.1:55440."));
  } catch {
    console.error("Run node scripts/workspace-webhooks.cjs configure before starting the receiver.");
    process.exitCode = 1;
  }
}

module.exports = { createReceiver, verifySignature };
