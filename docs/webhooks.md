# Webhooks

Use the [enhancement workspace setup](feature-workspace.md#start-the-local-services). On an existing local Supabase stack, restart only the isolated project once to pick up Mailpit SMTP on port 55435. Keep its database backup.

```powershell
Set-Location '<path-to-enhancement-checkout>'
npx.cmd --yes supabase@3.4.0 stop --project-id seed-retail-enhancement
npx.cmd --yes supabase@3.4.0 start --network-id seed-retail-enhancement | Out-Null
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/configure-workspace-auth.ps1
npx.cmd --no-install prisma generate
npm.cmd run db:migrate
npm.cmd run fixture:auth
node scripts/workspace-connections.cjs configure
node scripts/workspace-webhooks.cjs configure
npm.cmd run dev:workspace
```

Run the last command in its own terminal. Use two more terminals in the same directory.

```powershell
npm.cmd run receiver:webhooks
```

```powershell
npm.cmd run worker:webhooks
# For a one-shot poll that drains all currently due jobs, use this instead.
npm.cmd run worker:webhooks -- --once
```

The worker checks the isolated Prisma database marker and the local Supabase Auth endpoint before starting. It polls PostgreSQL once per second when idle. Stop it with Ctrl+C. Pausing a subscription holds its queued events and alerts while the app remains available. A delivery that is already in progress can finish before the pause is acknowledged. The database retains outstanding jobs across a worker restart.

The setup reads `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_ROLE_KEY`, `SEED_CONNECTION_KEYS`, and `SEED_CONNECTION_ACTIVE_KEY` from the enhancement environment. The first setup provisions the connection vault keyring. The webhook setup turns on `SEED_WEBHOOK_LOCAL_RECEIVER` and `SEED_WEBHOOK_LOCAL_MAIL`, creates an ignored local receiver secret file and verifies `webhook-owner@seed.test` on the existing synthetic Shop A owner. Keep the keyring and receiver secret in protected storage. The optional `SEED_WEBHOOK_RECEIVER_SECRET` overrides the sample receiver's local file. Use an independent signing secret for every non-fixture subscription. Generate a 32-byte random value encoded with base64url and provision it out of band to the receiver. The app encrypts it and provides no readback.

## Configure a subscription and test it

1. Sign in at `http://127.0.0.1:3000/login` as `9876500001` with code `123456`. Select **Fixture Shop A**.
2. Open **Settings → Webhooks**. Under **New subscription**, enter a name, the destination and a warehouse. Select the events. Optionally enter the exact ID of an existing order in that warehouse and a delay in seconds. The event checkboxes match any selected event. The warehouse and optional order ID must also match.
3. For the local receiver, enter `http://127.0.0.1:55440/webhook`. Open the generated file with `notepad.exe .workspace/webhook-receiver-secret.txt` and paste its contents into **Signing secret**. With the verified fixture account you can select **Email final failures to webhook-owner@seed.test**. Click **Create subscription**.
4. In the subscription card, enter **Test delay (seconds)** and click **Schedule test**. Use **View history → Refresh history** to see the event ID, result, next run and attempts. Test deliveries only go to that subscription and bypass its event and order filters.
5. For normal traffic, confirm an order in **Inventory → Orders & backorders**, or use **Inventory → Packing & shipments** to pack, ship or record delivery of a selected package. The fully delivered event is written at the transition when all units are delivered. Events are recorded from these workflows when they commit, starting with this migration. Past orders and packages produce no historical replay automatically.
6. Click **Pause** to hold deliveries. Click **Resume** to continue. Use **Edit subscription** to change configuration. The fixed warehouse protects against routing a queued record to a different warehouse. To rotate a signing secret, pause, update the receiver, save the new secret on the paused subscription, then resume. Destination and signing secret changes apply to outstanding work. Event selection, order filters and delay changes apply to future events.
7. In **Delivery history**, expand **Attempts** for the receiver status and retry outcome. **Replay delivery** applies to completed or finally failed deliveries and preserves the original event ID, timestamp and payload. Pause also holds replay. The history lists the most recent 20 attempts per delivery and supports paging to older deliveries.

Saving binds the subscription to the current administrator. An administrator with a verified test email can enable alerts for that address.

The local receiver supports four destinations under `http://127.0.0.1:55440`. Use `/webhook` for success, `/retry` for one temporary 503 per event while the sample process runs, `/fail` for repeated 503 responses, and `/redirect` to confirm a 307 is recorded without following it. Its single durable effect is an exclusively created JSON file per event in `.workspace/webhook-receiver-events`. To confirm an email after final failure, open `http://127.0.0.1:55434` and look for **SEED webhook delivery failed**. The app verifies the recipient's current local Supabase email and administrator membership again in the worker. It creates one existing in-app system notification and enqueues at most one email per subscription and event across replay cycles. The email job has its own history. [Supabase local SMTP configuration](https://supabase.com/docs/guides/local-development/cli/config) · [Mailpit API](https://mailpit.axllent.org/docs/api-v1/)

## Receiver contract

SEED sends an HTTP POST with a JSON envelope and three signing headers. The envelope contains `id`, `type`, `version`, `occurredAt`, and `data`. For operational events, data contains the warehouse ID, order ID and affected entity ID. Test events contain the warehouse ID. The stable timestamp is `occurredAt`. The signing timestamp is the Unix time in seconds for each attempt so delayed deliveries and controlled replay can still pass a freshness check.

- Read the raw request body. Extract `Seed-Event-Id`, `Seed-Timestamp` and `Seed-Signature`. Reject invalid or duplicate header values. Check that the timestamp is within an agreed window such as five minutes.
- Compute HMAC-SHA256 using the provisioned secret as UTF-8 bytes over the event ID, a literal period, the timestamp, another literal period, and the unchanged body bytes. Compare the expected digest with the hexadecimal digest after the signature's `v1=` prefix in constant time.
- Check that the parsed body ID matches the signed header and that the version and event type are supported. In one receiver transaction, insert the event ID into a unique processed-events table and apply its effect. Return 2xx for a valid previously processed event, too. Scope that uniqueness to the intended receiver integration if it intentionally serves several independent subscriptions. See the [sample receiver](../scripts/webhook-receiver.cjs).
- The worker retries timeouts, connection failures, 408, 425, 429 and 5xx responses up to four total attempts with 10, 30 and 120 second waits. It records other non-2xx responses as final failures. A lost worker lease also consumes an attempt. A handler may have reached the receiver before a crash or timeout. Bounded retries can produce duplicate deliveries and end in final failure that requires operator replay.
- Public destinations use HTTPS on 443 and resolve only to public IP addresses. Each attempt re-resolves and connects directly to one vetted address while preserving the original TLS hostname. Redirects are treated as permanent failures. Only the exact sample loopback port and paths are accepted with the local flag in the isolated environment. History shows a status code and a fixed result description. Diagnostic output excludes response bodies and secrets. [Node.js HTTPS](https://nodejs.org/api/https.html#httpsrequestoptions-callback) · [Node.js IP blocklists](https://nodejs.org/api/net.html#class-netblocklist)

## Extend or recover the worker

New producers append their event with a stable operation ID inside their business transaction. The shared integration queue provides per-business scopes, scheduling, locking, attempts and lease recovery. Register new server-side job handlers in their worker entry point. Enforce business ownership and warehouse or customer access in the handler before starting work. For a provider-backed handler, use the connection registry's `captureConnectionWork` and `runConnectionWork` to reject queued work under a revoked or superseded connection. General recurring schedules and richer notifications belong in Automation. [PostgreSQL row locking](https://www.postgresql.org/docs/17/sql-select.html#SQL-FOR-UPDATE-SHARE)

Pause the affected subscription or stop the worker to halt dispatch without losing events. Keep the migration and stored records. Restart the worker, correct the endpoint or rotate a signing secret, resume, then replay a failed delivery. To disable the loopback exceptions, pause the local subscriptions, set the two local webhook flags to `0`, and restart the app and worker. Keep the old vault key IDs until all encrypted records and backups that depend on them have been rekeyed or retired. Before running `npm.cmd run test:webhooks`, stop the continuous worker and sample receiver. The tests start their own receiver on port 55440 and invoke the worker for their fixture businesses.
