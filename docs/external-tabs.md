# External tabs

Use the [isolated enhancement workspace](feature-workspace.md#start-the-local-services). The app uses the existing Prisma and Supabase services. The external tab feature has no worker or scheduler.

## Approve origins

The deployment administrator adds comma-separated exact public HTTPS origins to the enhancement `.env`. `SEED_EXTERNAL_TAB_ORIGINS` allows links. `SEED_EXTERNAL_TAB_EMBED_ORIGINS` allows embedding for origins that also appear in the link list. Write an origin as scheme, host, and optional port. Enter the full page path in the app when adding a tab. Wildcards, IP literals, local host names, credentials, query strings, and fragments are rejected for normal tabs. Choose trusted site origins and clean paths, and use the external site's own authentication where needed. Restart SEED after changing approvals.

Only the browser contacts the destination. The application never adds SEED identifiers, tokens or customer details to the URL, and the browser opens it with no referrer or opener. An authorized embed's private frame document limits its external frame to the saved origin, including HTTP redirects. The sandbox permits scripts and uses an opaque origin. It blocks forms, popups, top-level navigation and other capabilities. A site can separately refuse to be framed with its `frame-ancestors` policy or `X-Frame-Options`. SEED displays fallback instructions on every embed. [HTML iframe standard](https://html.spec.whatwg.org/multipage/iframe-embed-object.html#attr-iframe-sandbox) · [Content Security Policy](https://www.w3.org/TR/CSP3/#directive-frame-src)

## Local HTTPS fixture

Start the local services described in the workspace guide first. In PowerShell run the following from the enhancement directory.

```powershell
npx.cmd --no-install prisma generate
npm.cmd run db:migrate
npm.cmd run fixture:auth
node scripts/workspace-external-tabs.cjs configure
npm.cmd run dev:workspace
```

Run the fixture in a second terminal from the same directory.

```powershell
npm.cmd run fixture:external-tabs
```

The configure command checks the isolated database marker and local Auth, then enables `SEED_EXTERNAL_TAB_LOCAL_FIXTURE` in the ignored enhancement `.env`. It generates a separate TLS key and certificate under `.workspace/external-tabs-fixture` using Git for Windows OpenSSL or `openssl` on PATH. Set `SEED_EXTERNAL_TAB_OPENSSL` to the executable path if needed. The fixture exception applies to the exact `https://127.0.0.1:55441` origin and three fixture paths in this workspace.

To test it in a visible local Chrome session, open a dedicated profile that trusts only that test certificate's public key. This leaves the operating system and usual browser profile trust settings intact.

```powershell
$externalTabPin = node scripts/workspace-external-tabs.cjs fingerprint
$externalTabChrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$externalTabProfile = Join-Path (Get-Location).Path '.workspace/external-tabs-chrome'
& $externalTabChrome "--ignore-certificate-errors-spki-list=$externalTabPin" "--user-data-dir=$externalTabProfile" 'http://127.0.0.1:3000/login'
```

## Add a tab

1. In the enhancement app, sign in as `9876500001`, enter `123456`, and select **Fixture Shop A**.
2. Open **Settings → External tabs**. Under **New tab**, enter a **Label** and an approved **HTTPS destination**.
3. Choose **Embed in SEED** or **Open externally** under **Opening mode**. In **Visibility**, choose **All active business members** or **Selected roles or members**. For selected visibility, check any allowed role or named member. If the tab requires warehouse access, select both the **Warehouse restriction** and **Required capability**. That capability is required in addition to audience membership.
4. Click **Add tab**. Open its new sidebar entry. For a local embed use `https://127.0.0.1:55441/embed`. The fixture displays **Consenting external page**, **No referrer** and **Parent access blocked**. For a framing refusal, add `https://127.0.0.1:55441/blocked` in embed mode. Click **Open externally** above the frame to read the page in a new browser tab. Use `/redirect` to test a redirect to a different origin being blocked by SEED's frame policy.
5. In **Settings → External tabs**, use **Edit tab → Save changes**, **Move up**, **Move down**, **Disable tab**, or **Enable tab**. **Remove tab → Confirm removal** takes the tab out of navigation and archives the record. Disabled and removed tabs cannot be opened through their saved SEED route.
6. To verify a restricted tab, create one with only **Business owner** selected. Copy its SEED viewer URL. Sign out and sign in as `9876500002` with code `123456`. The employee can use tabs shared with all members. The restricted tab and its direct viewer, frame and redirect routes deny access.

## Recover

Disable a tab to preserve its position and settings for later reactivation. Correct a removed approval in configuration or save an approved URL and mode. To disable the loopback test, set `SEED_EXTERNAL_TAB_LOCAL_FIXTURE=0`, stop the fixture and restart SEED. Revocation applies on subsequent reads and opens. An external page a user has already opened is governed by that site's permissions.

`npm.cmd run test:external-tabs` uses synthetic memberships in the isolated database. It validates server access, redirects, frame policies, duplicate requests, and concurrent reorder without requesting any external site. The Chrome walkthrough uses the local HTTPS fixture.
