# SEED local usage and recovery guide

Use the enhancement checkout and its synthetic test services for this walkthrough. The [feature-by-feature manual tests](manual-feature-tests.md) give click-by-click examples for all 17 PDF features. The [final QA report](final-qa-report.md) records the evidence and remaining release gates.

## Start the local app

Run from the enhancement checkout in PowerShell with Node.js 22.12 or newer in a supported even-numbered release, PostgreSQL 17, and Docker Desktop.

```powershell
Set-Location '<path-to-enhancement-checkout>'
npm.cmd ci
npx.cmd --no-install prisma generate
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-workspace-db.ps1
docker network inspect seed-retail-enhancement-local *> $null
if ($LASTEXITCODE -ne 0) {
  docker network create -o 'com.docker.network.bridge.host_binding_ipv4=127.0.0.1' seed-retail-enhancement-local
}
npx.cmd --yes supabase@3.4.0 start --network-id seed-retail-enhancement-local | Out-Null
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/configure-workspace-auth.ps1
npm.cmd run db:verify
npm.cmd run db:migrate
npm.cmd run fixture:auth
npm.cmd run dev:workspace
```

The root `.env` uses `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SECRET_ROLE_KEY`. Leave Gmail credentials empty. Set the canonical `SEED_APP_ORIGIN` and allow-list its exact `/auth/callback` URL for staff email confirmation. The app database is `seed_enhancement` at `127.0.0.1:55439`. Supabase Auth and Storage are at `127.0.0.1:55431` and Mailpit is at `127.0.0.1:55434`. See the setup note for the older Windows Docker binding caveat and service shutdown commands. [Enhancement setup](feature-workspace.md#start-the-local-services) · [Security checks](security-hardening.md#manual-checks)

Open [SEED sign-in](http://127.0.0.1:3000/login). Use `9876500001` for the owner of Fixture Shop A, `9876500002` for Sam Fixture in Shop A, or `9876500003` for the owner of Fixture Shop B. The local verification code is `123456`.

## Walk through a warehouse order and invoice

1. Sign in as the owner of **Fixture Shop A**. Open **Inventory**. Under **Warehouse management**, enter a unique **Warehouse name** and **Warehouse code**, then click **Create warehouse**. Under **Staff access**, choose **Sam Fixture (EMPLOYEE)** and the new **Access warehouse**. Check **View**, **Pack**, and **Receive**, then click **Save access**.
2. In **Inventory**, use **Receive stock** to put eight units of **Fixture Item A** in the new warehouse. In **Parties**, save a shipping address for **Fixture Customer A** if needed. In **Settings → Customer portal**, find that customer, enter a synthetic address in **Customer email**, and click **Save customer email**.
3. In **Billing → Sales**, select that warehouse. Add a line for **Fixture Item A**, **Warehouse**, quantity **10**, unit price **100.00**, tax **0**, and discount **0**. Add a second line for one unit as **Supplier dropship** at **150.00**, zero tax and discount. Select **Fixture Customer A**, select its saved shipping address, then click **Confirm sale**. The warehouse line has eight allocated units and two outstanding.
4. Open **Inventory → Orders & backorders → Purchase receiving** in the same warehouse. Select the product, enter **2** in **Ordered quantity**, and click **Open replenishment order**. Enter **2** for the open line, check **Preview receipt allocation**, then click **Post receipt**. Return to **Fulfillment orders** and check that all ten warehouse units are allocated.
5. Open the order's **Packing & shipments** link. Enter **10** and click **Create draft package**. Use **Package action → Mark packed**. Preview or issue a packing slip if required. Choose **Package action → Ship package**, enter the carrier, a unique tracking number and shipping date, then click **Ship package**. There should be one ten-unit stock issue in this warehouse. Use **Record delivery** when the goods arrive.
6. In **Billing → Supplier purchasing**, find the mixed sale's supplier line. Choose **Fixture Supplier A**, enter one unit at **60.00** with zero tax and discount, and click **Create dropship PO**. Record **Confirm quantity** and **Record dispatch** with different supplier update references. The supplier payable becomes **60.00** and the dispatch leaves warehouse stock unchanged.
7. In **Billing → Sales**, open the sale's **Invoice document**. Review the source and click **Issue document** in **Billing → Documents**. In **Settings → Customer portal**, search for the customer, click **Publish invoice** and **Create invitation**. Open the private invitation link in a separate browser profile. Request the verification link, then open it from the local Mailpit inbox in that same profile.
8. In the portal, open **Shipments** and **Invoices**. Verify both tracking references and the **1,150.00** invoice. Use **View invoice** or **Download PDF**. With Stripe sandbox configured, click **Pay invoice** and finish hosted checkout. Once the signed event is applied, the invoice balance becomes **0.00** while shipment status stays independent. [Portal and Stripe setup](customer-portal.md)

## Where to find the other features

| Task | In the app |
| --- | --- |
| Import channel orders | **Billing → Channels**. Create a fixture channel, save SKU and location mappings, then **Use sample order → Preview import → Submit fixture event**. Wait for or run the channel worker before checking exports. [Fixture steps](channels.md) |
| Connect a test store | Authorize Shopify in **Settings → Connections**, then link it in **Billing → Channels**. Keep writes paused until import and location mapping are confirmed in the dedicated development store. [Shopify setup](shopify.md) |
| Exchange EDI fixtures | **Settings → EDI**. Save a profile and mapping, **Queue fixture import**, then **Refresh messages**. For outbound, **Create preview → Approve and queue**. [EDI examples](edi.md) |
| Plan fit in a carton | **Inventory → Packing & shipments → Packing setup**. Save verified measurements and an active carton. On a draft package choose **Packing recommendations → Generate recommendations → Save recommendation**. [Packing examples](packing-recommendations.md) |
| Change document layout or reporting categories | **Billing → Documents** for templates, current issues and replacements. **Analytics** for reporting tags, filters and authorized CSV export. |
| Configure a stock alert or overdue rule | **Settings → Automations → New rule**. Pick the warehouse and trigger, **Dry run**, then **Save draft → Enable rule**. [Rule examples](automations.md) |
| Apply a discount formula or overdue fee | **Settings → Finance formulas** to preview, save and publish a version. Use the selected Billing sale or enabled automation for a fee. [Formula examples](finance-formulas.md) |
| Set up a signed callback | **Settings → Webhooks**. Set the warehouse and events, save the subscription, and use its test delivery and attempt history. [Webhook setup](webhooks.md) |
| Open an approved external tool | **Settings → External tabs** for destination and audience. Open the enabled entry in the app navigation. [Link and embed setup](external-tabs.md) |
| Use the PWA | **Inventory → Warehouse mobile** opens `/staff`. Choose a business and warehouse, use code entry or the supported camera, then follow **Orders** and **Shipments**. [PWA installation](staff-mobile.md) |
| Use the native client | Follow the development-build and device steps, then open **SEED Warehouse Staff** and choose **Inventory**, **Orders**, **Shipments**, or **Devices**. [Android and iOS setup](native-warehouse.md) |

## Workers and schedules

Start each applicable worker in its own terminal from the enhancement root. Core warehouse, billing, invoice, and portal actions run on request.

| Work | Command and configuration |
| --- | --- |
| Fixture channels and Shopify | `npm.cmd run worker:channels`. For one isolated poll, append `-- --once --business demo-local-auth-business-a`. Shopify uses `SEED_SHOPIFY_CLIENT_ID`, `SEED_SHOPIFY_CLIENT_SECRET`, and `SEED_SHOPIFY_SHOPS`. [Shopify setup](shopify.md) |
| EDI fixture mailbox | `npm.cmd run worker:edi`, with `SEED_EDI_TEST_ENABLED=1` for the sandbox. Also accepts `-- --once --business <business-id>`. [EDI setup](edi.md) |
| Signed callbacks | `npm.cmd run worker:webhooks`. The local sample receiver is `npm.cmd run receiver:webhooks`. Setup uses `SEED_CONNECTION_KEYS`, `SEED_CONNECTION_ACTIVE_KEY`, `SEED_WEBHOOK_LOCAL_RECEIVER`, and `SEED_WEBHOOK_LOCAL_MAIL`. [Receiver setup](webhooks.md) |
| Scheduled rules and overdue scans | `npm.cmd run worker:automations`. The worker calculates due runs using the saved business timezone. It also accepts `-- --once --business <business-id>`. [Scheduling and recovery](automations.md) |
| Stripe sandbox | Set `SEED_PORTAL_ORIGIN`, `SEED_PORTAL_STRIPE_BUSINESS_ID`, `SEED_PORTAL_STRIPE_MODE`, `SEED_PORTAL_STRIPE_SECRET_KEY`, and `SEED_PORTAL_STRIPE_WEBHOOK_SECRET`. Forward the sandbox events to `/api/portal/stripe` using the Stripe CLI command in the portal guide. [Stripe setup](customer-portal.md#stripe-sandbox-setup-and-verification) |
| Device notifications | `npm.cmd run worker:native-push` with `SEED_NATIVE_PUSH_PROJECT_ID` and `SEED_NATIVE_PUSH_ACCESS_TOKEN` for a dedicated Expo test project. The client needs `EXPO_PUBLIC_EXPO_PROJECT_ID` and its platform setup. [Native push setup](native-warehouse.md#notifications-and-device-access) |

External tabs use `SEED_EXTERNAL_TAB_ORIGINS`, `SEED_EXTERNAL_TAB_EMBED_ORIGINS`, and optionally `SEED_EXTERNAL_TAB_LOCAL_FIXTURE`. Local Connections uses `SEED_LOCAL_TEST_CONNECTIONS` with the vault keys. PDF downloads use the installed browser or `DOCUMENT_CHROME_PATH`. Set environment values in the ignored files and restart the affected process.

## Manual acceptance checklist

| Setup | Action | Expected screen | Expected record or effect |
| --- | --- | --- | --- |
| Owner, Sam, and a second warehouse with no grant | As Sam, search inventory with no warehouse selected and as a second check request `/inventory/export?warehouse=<denied-id>` | Search omits the restricted warehouse and its stock. Export is denied. | The response contains no restricted rows. No stock or access state changes. |
| Short two units on the walkthrough order | Try receiving three against a replenishment line for two, then receive two | Over-receipt fails. A valid receipt appears in **Purchase receiving** and clears the outstanding demand. | One receipt for two units. Retrying the same request ID has one stock effect. |
| Allocated order with ten units | Open it on two screens and try to claim the same remaining ten units | One draft claims the items. The other screen refreshes or reports the available limit. | Claimed units never exceed the allocated quantity. Packing has no physical stock effect. |
| Packed box with a unique tracking reference | Send **Ship package** twice with the same operation ID, or interrupt the reply and use the mobile recovery controls | The package shows shipped and the replay reports the existing outcome. | One physical dispatch with stock and order reservation reduced once. |
| Mixed order with confirmed supplier PO | Submit the same supplier dispatch reference twice, then try reusing it with a different quantity | The first dispatch is retained. A changed replay fails validation. | One supplier payable posting and no warehouse movement for supplier units. |
| Published invoice and a second verified customer in the same business | Open the invoice and PDF as the other customer by substituting the document ID in the direct URL | The other customer sees no invoice and receives a 404 for the file. | No read grant, document change, or payment attempt is created. |
| Stripe sandbox invoice | Complete checkout and resend the same signed event. Try an invalid signature in the test harness. | The valid payment clears the balance. The invalid event is rejected. | One receipt to Stripe Clearing. Fulfillment and stock are unaffected. |
| Fixture channel with no mapping | Submit the sample, add SKU and location mappings, retry the inbox item, then replay the same source order | The inbox shows a mapping exception, then an applied order. | One sale, one warehouse confirmation event, and one allocation. |
| Webhook endpoint returning one retryable failure | Stop the worker after the first attempt, wait for the due time, then start it again | Attempt history shows the retry and success. | One event ID across attempts. The receiver deduplicates it. |
| PWA and a supported test device | Install the PWA, try a leading-zero barcode, then go offline, reload, and reconnect | Exact lookup works. The offline screen contains public content. | No offline stock changes or private cached records. |
| Two native test devices on the same account | On the second installation open **Devices → Revoke device**. Refresh the first. Then test camera and push on available physical devices. | The first returns to sign-in. Camera denial leaves the code field available. Push previews are generic. | Revoked sessions cannot read, write, or receive future alerts. |

## Backup, cutover, and recovery

1. Before any future cutover, record the source revision, migration checksums, and the database identity. Rehearse with an empty database and a representative copy. Review every migration that has never run on the target. The six original migrations include historical destructive changes before the supported pre-warehouse baseline, so an older installation needs its own data-preserving upgrade plan.
2. Pause workers, provider writes, new checkout, warehouse receipts and dispatch, and other writers at the cutover boundary. Export a protected database backup, Auth users and settings, Storage metadata and objects, and the credential keyring and signing settings. Keep a record of in-flight payment sessions, provider cursors, and the last accepted event IDs. An app PostgreSQL dump alone covers only the app database.
3. Restore into a new empty rehearsal database and compare row counts, stock totals by warehouse, reservations, movements, balances, and issued-document snapshots. Restore the matching Auth and Storage data to test identity links and private downloads. Review flagged legacy differences with the owner before any correction.
4. After migrations, run the read-only audit and the checklist against isolated test providers. Keep legacy Sale and Purchase records on their original stock path. Start workers one at a time and confirm queues and write flags before enabling external delivery.
5. On failure, pause affected workers and preserve attempts and provider references. **Retry** with the same operation or event ID where the provider supports that link. For an ambiguous payment or dispatch, reconcile against the authoritative provider and stock history first. Keep issued documents, movement history and already-posted receipts. Roll back application code only when compatible with the installed schema. A restore replaces a database timeline, so plan explicitly for valid records created after the backup.

For an isolated local application backup, use the following commands. First run `npm.cmd run db:verify` in the enhancement root. Each PostgreSQL command prompts for the local `seed_workspace` password. Use a fresh restore database name so `createdb` fails if it already exists.

```powershell
$seedPg = 'C:\Program Files\PostgreSQL\17\bin'
$seedNewDb = 'seed_readiness_restore_manual'
$seedBackup = Join-Path (Resolve-Path .workspace) ("seed-backup-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + ".dump")
& "$seedPg\pg_dump.exe" -h 127.0.0.1 -p 55439 -U seed_workspace -W -Fc --no-owner --no-privileges -f $seedBackup seed_enhancement
if ($LASTEXITCODE) { throw 'Backup failed. Stop before restoring.' }
& "$seedPg\createdb.exe" -h 127.0.0.1 -p 55439 -U seed_workspace -W $seedNewDb
if ($LASTEXITCODE) { throw 'The fresh restore database could not be created.' }
& "$seedPg\pg_restore.exe" -h 127.0.0.1 -p 55439 -U seed_workspace -W --exit-on-error --no-owner --no-privileges -d $seedNewDb $seedBackup
if ($LASTEXITCODE) { throw 'Restore failed. Preserve the backup and investigate before proceeding.' }
```

Keep the app pointed at its usual enhancement database during restore. Do not assign the restore target the app's workspace marker. To stop features while preserving their records, pause the channel, integration or rule in Settings. Set `SEED_PORTAL_STRIPE_ACCEPT_NEW=0` to pause new Checkout sessions while keeping settlement and reconciliation. Set `SEED_NATIVE_ENABLED=0` and stop the native push worker to pause the native clients. Keep valid stock, ledger, document, attempt, and device history.
