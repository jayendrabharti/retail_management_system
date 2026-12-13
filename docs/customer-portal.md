# Customer portal

Use the isolated enhancement workspace and [local services](feature-workspace.md#start-the-local-services). The native Prisma database uses port 55439 and local Supabase Auth uses port 55431. The local mail inbox is [Mailpit](http://127.0.0.1:55434). Use synthetic email recipients. The portal works for viewing and downloads with Stripe disabled.

```powershell
Set-Location '<path-to-enhancement-checkout>'
npm.cmd run db:verify
npx.cmd --no-install prisma generate
npm.cmd run db:migrate
npm.cmd run fixture:auth
npm.cmd run dev:workspace
```

The portal keeps the existing Prisma and Supabase environment. Set `SEED_PORTAL_ORIGIN=http://127.0.0.1:3000` in the ignored enhancement `.env` for local testing. Existing local stacks started before this task need one normal stop/start to load the callback allowlist, retaining volumes.

```powershell
npx.cmd --yes supabase@3.4.0 stop --project-id seed-retail-enhancement
npx.cmd --yes supabase@3.4.0 start --network-id seed-retail-enhancement-local | Out-Null
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/configure-workspace-auth.ps1
```

The Auth project allows the exact `/portal/auth` callback. For another test origin, add that origin's callback in the test Auth project, and use its matching `SEED_PORTAL_ORIGIN`. Supabase sends a PKCE verification link that must open in the browser that requested it. [Supabase PKCE](https://supabase.com/docs/guides/auth/sessions/pkce-flow)

## Staff guide

1. Sign in as a business administrator. In **Parties**, add the customer if they do not have an active customer record.
2. Open **Settings → Customer portal**, enter the customer's name or email, click **Search customers**, and select the customer. Enter **Customer email** and click **Save customer email**. Changing the address revokes prior invitations and portal access. The existing invoice and payment history stays on the customer record.
3. Enter **Expires after (hours)** between 1 and 168. Click **Create invitation**. Copy the **Invitation link** and share it privately with the named customer. SEED stores its hash and sends the verification email only after the customer opens the link and requests it. Creating a fresh invitation revokes earlier pending links for that Party. Use **Revoke invitation** or **Revoke access** to remove a pending link or enrolled access.
4. For billing, expand **Issue an invoice for a recent sale** and open **Issue & print** for the sale. In **Billing → Documents**, confirm **Invoice**, review the source, and click **Issue document**. An older issue without a recorded customer needs **Replacement reason → Issue replacement**. The original issue remains immutable.
5. Return to the customer in **Settings → Customer portal**. In **Invoice publication**, click **Publish invoice** on the latest eligible document. **Withdraw from portal** removes the customer's access while retaining the issued copy and payment history. Publishing a replacement withdraws the previous customer copy.
6. In **Stripe payment reconciliation**, open **Provider references and events** to review attempts and verified events. Use **Reconcile with Stripe** to retrieve the authoritative Checkout Session and refunds. If creation timed out before SEED could save the session, retry checkout within one hour or enter the session ID located in the sandbox for that attempt. Use **Expire open checkout** to cancel one that Stripe confirms is open. A staff member initiates partial or full refunds in the Stripe sandbox. The refund webhook or reconciliation applies the accounting correction once.

## Customer guide

1. Open the invitation link and click **Email me a verification link**. Open the email link in that same browser. For an existing verified session, **Use my signed-in email** accepts the invitation when the verified email matches. On later visits, use [Customer sign-in](http://127.0.0.1:3000/portal/sign-in) and click **Send secure sign-in link**.
2. Open **Orders**, **Shipments**, or **Invoices**. Use **View invoice** for a print-ready copy or **Download PDF** for a private PDF. Download requires Chrome or Chromium on the app server and uses the existing `DOCUMENT_CHROME_PATH` option.
3. When **Pay invoice** is available, click it to pay the displayed outstanding balance on Stripe Checkout, or choose **Cancel checkout** in **Payment activity** after coming back. Refresh **Invoices** to see provider confirmation. A browser return alone leaves the balance as posted. A pending result waits for the provider.
4. In **Profile**, edit **Display name** and click **Save profile**. Changes to the seller's Party record, billing address, or verified email go through the seller.

## Stripe sandbox setup and verification

- Configure `SEED_PORTAL_STRIPE_BUSINESS_ID` with the isolated merchant business ID. For the seeded Shop A this is `demo-local-auth-business-a`. Use `SEED_PORTAL_STRIPE_MODE=test`, a matching sandbox `SEED_PORTAL_STRIPE_SECRET_KEY`, and the local forwarding endpoint's `SEED_PORTAL_STRIPE_WEBHOOK_SECRET`. Restart the app after setting them. The API adapter uses Stripe version `2026-11-18.endive`.
- With the Stripe CLI authenticated to that sandbox, run this in a separate terminal. Set the signing secret printed by that listener in the ignored enhancement `.env`. Never copy it to test logs or source.

```powershell
stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,refund.created,refund.updated,refund.failed --forward-to http://127.0.0.1:3000/api/portal/stripe
```

- Create a warehouse-backed sample sale with a synthetic customer and invoice, publish it, and complete checkout from the portal with a sandbox test card. Verify the amount, currency, and invoice at Stripe. Copy the event ID, resend it from the dashboard or CLI, and use **Reconcile with Stripe**. In the ledger, verify one receipt referencing `stripe:<session ID>`. Test both a partial and a full refund and confirm the reversed receipt reopens the balance. A generic Stripe CLI trigger creates a Session unbound to a SEED invoice and cannot validate settlement. [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment?ui=full-page) · [Webhook delivery](https://docs.stripe.com/events/manage-webhook-endpoints) · [Refunds](https://docs.stripe.com/refunds)
- Run `npm.cmd run test:customer-portal` without keys for signed fixtures against isolated PostgreSQL. The tests intercept Stripe HTTP at the adapter boundary. They exercise the real portal authorization, immutable-copy logic, webhook verification, transaction and refund code. Webhooks and staff-triggered reconciliation run on request. No scheduler or worker is required.

## Accounting and recovery

The portal checks the immutable invoice's customer, the current sale, and the verified enrollment on every protected read. It uses the live invoice principal balance for checkout. Payable warehouse sales must match the published invoice total and ledger currency. Legacy stock-applied sales and externally managed channel sales are viewable when published, with payment handled by their original workflows. Separately posted overdue fees stay in the existing finance workflow.

Checkout uses a stable attempt ID and Stripe's idempotency key. A signed event or authenticated Stripe retrieval verifies the bound Session, invoice, attempt, mode, amount, currency and intent before posting. Receipts debit **Stripe Clearing** and credit **Accounts Receivable**. Refunds reverse that entry and reopen the outstanding principal when applicable. Payment never changes order or shipment status. If an offline receipt changes the balance while Stripe captures a payment, the portal flags it for review and preserves ledger consistency. Reconcile after a correction or refund the overage in Stripe. [Stripe idempotency](https://docs.stripe.com/api/idempotent_requests)

Set `SEED_PORTAL_STRIPE_ACCEPT_NEW=0` and restart to pause new checkouts while keeping existing webhooks and reconciliation active. Keep the merchant's keys, event sender, and attempt history available until all open and pending payments are reconciled. Withdraw invoice publication or revoke access to stop portal viewing. The provider adapter supports one configured merchant, the invoice currency, and card Checkout. Stripe payout matching, disputes, provider fees, and currency conversion need their own accounting workflows. Verify supported currencies and test account eligibility in the Stripe sandbox before live use.

