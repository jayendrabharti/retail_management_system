import "server-only";

import { createClient } from "@supabase/supabase-js";
import nodemailer from "nodemailer";
import { isolatedFixturesEnabled } from "@/lib/fixture-environment";

const testEmail = /^[a-z0-9][a-z0-9._+-]{0,62}@seed\.test$/;

export function webhookMailEnabled() {
  return process.env.SEED_WEBHOOK_LOCAL_MAIL === "1" && isolatedFixturesEnabled();
}

export function verifiedTestEmail(user?: { email?: string; email_confirmed_at?: string } | null) {
  const email = user?.email?.toLowerCase();
  return user?.email_confirmed_at && email && testEmail.test(email) ? email : null;
}

export async function verifyAlertRecipient(authId: string) {
  if (!webhookMailEnabled()) return null;
  const client = createClient("http://127.0.0.1:55431", process.env.SUPABASE_SECRET_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(2500) }) },
  });
  const { data, error } = await client.auth.admin.getUserById(authId);
  if (error && error.status !== 404) throw error;
  return verifiedTestEmail(data.user);
}

export async function sendWebhookFailureMail(email: string, eventId: string, deliveryId: string) {
  await sendLocalAlert({
    from: "SEED alerts <webhooks@seed.test>", to: email,
    subject: "SEED webhook delivery failed",
    messageId: `<webhook-${deliveryId}@seed.test>`,
    text: `Webhook delivery exhausted its retries or received a permanent rejection.\nEvent ID: ${eventId}\nDelivery ID: ${deliveryId}\nOpen Settings > Webhooks to review the attempts.\n`,
  });
}

export async function sendLocalAlert(message: { from: string; to: string; subject: string; messageId: string; text: string }) {
  if (!webhookMailEnabled() || !testEmail.test(message.to)) {
    throw new Error("Local mail unavailable");
  }
  const transport = nodemailer.createTransport({
    host: "127.0.0.1", port: 55435, secure: false, ignoreTLS: true,
    connectionTimeout: 1750, greetingTimeout: 1750, socketTimeout: 2500,
  });
  try {
    const receipt = await transport.sendMail(message);
    if (receipt.accepted.length !== 1) throw new Error("Local SMTP did not accept the recipient");
  } finally {
    transport.close();
  }
}
