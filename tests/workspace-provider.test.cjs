const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { createClient } = require("@supabase/supabase-js");
const { verifyWorkspaceAuth } = require("../scripts/workspace-services.cjs");

test("local fixed OTP and owner-scoped Storage permissions", async () => {
  await verifyWorkspaceAuth();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const client = () => createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const a = client();
  const b = client();
  const anonymous = client();
  const phoneA = "+919876500001";
  const phoneB = "+919876500003";
  for (const [session, phone] of [[a, phoneA], [b, phoneB]]) {
    assert.equal((await session.auth.signInWithOtp({ phone })).error, null);
    const wrong = await session.auth.verifyOtp({ phone, token: "000000", type: "sms" });
    assert(wrong.error);
    const valid = await session.auth.verifyOtp({ phone, token: "123456", type: "sms" });
    assert.equal(valid.error, null);
    assert(valid.data.user);
  }

  const file = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+u/QAAAABJRU5ErkJggg==", "base64");
  for (const bucket of ["avatars", "images"]) {
    const object = "workspace-test/" + randomUUID() + ".png";
    const content = { contentType: "image/png" };
    assert((await anonymous.storage.from(bucket).upload(object, file, content)).error);
    assert.equal((await a.storage.from(bucket).upload(object, file, content)).error, null);
    assert((await a.storage.from(bucket).upload(object, file, content)).error);
    const publicUrl = a.storage.from(bucket).getPublicUrl(object).data.publicUrl;
    assert.equal((await fetch(publicUrl)).status, 200);
    await b.storage.from(bucket).remove([object]);
    assert.equal((await fetch(publicUrl, { cache: "no-store" })).status, 200);
    assert.equal((await a.storage.from(bucket).remove([object])).error, null);
    assert.equal((await fetch(publicUrl, { cache: "no-store" })).ok, false);
  }
});
