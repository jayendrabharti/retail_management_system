const { randomBytes } = require("node:crypto");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { createClient } = require("@supabase/supabase-js");
const { openWorkspaceDatabase, verifyWorkspaceAuth } = require("./workspace-services.cjs");

const root = path.resolve(__dirname, "..");
const receiverSecretFile = path.join(root, ".workspace", "webhook-receiver-secret.txt");

async function configure() {
  const db = await openWorkspaceDatabase();
  try {
    await verifyWorkspaceAuth();
    const user = await db.user.findFirst({
      where: { phone: "+919876500001", isActive: true, ownedBusinesses: { some: { id: "demo-local-auth-business-a" } } },
      select: { userId: true },
    });
    if (!user) throw new Error("Run npm.cmd run fixture:auth for the isolated fixture owner first.");
    const supabase = createClient("http://127.0.0.1:55431", process.env.SUPABASE_SECRET_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (input, init) => fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(5000) }) },
    });
    const { data, error } = await supabase.auth.admin.getUserById(user.userId);
    if (error || !["+919876500001", "919876500001"].includes(data.user?.phone)) throw new Error("The isolated Auth fixture identity could not be verified.");
    const fixtureEmail = "webhook-owner@seed.test";
    if (data.user.email && data.user.email !== fixtureEmail) throw new Error("The fixture owner already has a different email address.");
    if (!data.user.email_confirmed_at || data.user.email !== fixtureEmail) {
      const result = await supabase.auth.admin.updateUserById(user.userId, { email: fixtureEmail, email_confirm: true });
      if (result.error || result.data.user?.email !== fixtureEmail || !result.data.user?.email_confirmed_at) {
        throw new Error("The isolated Auth fixture email could not be verified.");
      }
    }
    mkdirSync(path.dirname(receiverSecretFile), { recursive: true, mode: 0o700 });
    try { writeFileSync(receiverSecretFile, randomBytes(32).toString("base64url") + "\n", { mode: 0o600, flag: "wx" }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const file = path.join(root, ".env");
    const current = readFileSync(file, "utf8").split(/\r?\n/).filter((line) => !/^\s*SEED_WEBHOOK_LOCAL_(RECEIVER|MAIL)\s*=/.test(line));
    writeFileSync(file, current.join("\n").trimEnd() + "\n\nSEED_WEBHOOK_LOCAL_RECEIVER=1\nSEED_WEBHOOK_LOCAL_MAIL=1\n", { mode: 0o600 });
    console.log("Enabled the local receiver and Mailpit alerts in the ignored .env.");
    console.log("The fixture owner has a verified test email. The receiver secret is in .workspace/webhook-receiver-secret.txt.");
  } finally { await db.$disconnect(); }
}

if (require.main === module) {
  if (process.argv[2] !== "configure") {
    console.error("Run node scripts/workspace-webhooks.cjs configure.");
    process.exitCode = 1;
  } else {
    configure().catch(() => {
      console.error("Webhook setup failed. Verify the enhancement database, local Auth and the fixture:auth owner.");
      process.exitCode = 1;
    });
  }
}
module.exports = { receiverSecretFile };
