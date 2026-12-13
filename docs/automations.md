# Automations

Use the isolated enhancement workspace and its existing [PostgreSQL and Supabase setup](feature-workspace.md#start-the-local-services).

```powershell
Set-Location '<path-to-enhancement-checkout>'
npx.cmd --no-install prisma generate
npm.cmd run db:migrate
npm.cmd run fixture:auth
npm.cmd run dev:workspace
```

In another terminal in the same directory, run `npm.cmd run worker:automations`. The worker expands daily schedules and executes jobs on the shared PostgreSQL queue. For one poll limited to Shop A, use `npm.cmd run worker:automations -- --once --business demo-local-auth-business-a`. The worker verifies the database marker. The app uses the existing `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SECRET_ROLE_KEY`.

## Example 1 · Low-stock notification

1. Sign in to Fixture Shop A as `9876500001` with local OTP `123456`. Open **Settings → Automations** and select **New rule**.
2. Name it **Low-stock alert**, select the warehouse and **Stock crosses a low threshold**, and enter **3** in **Available stock at or below**. Choose **Fixture Item A** and **In-app notification**. Leave the action delay at zero.
3. Choose **Sample low-stock event** in **Preview event** and click **Dry run**. It simulates available stock falling from four to three and lists one planned notification. Use **Save draft**, then **Enable rule**.
4. In **Inventory**, receive five units of Fixture Item A into an empty test warehouse and transfer out three. Use that source warehouse for the rule. On the rule page click **Refresh history**. The history shows one condition match and one notification. Find the alert in the header's notifications menu.

The database records future committed decreases when an enabled rule subscribes to them. An alert requires crossing from above the threshold and stock still at or below it when the action executes. A further decrease while already below the threshold does not alert again. Stock can cross again after recovery. Existing balances and movements are kept, and historic stock changes are not replayed.

## Example 2 · Weekday overdue-invoice review

1. In **Billing → Sales**, select the fixture warehouse and create a sale for **Fixture Customer A** with a positive balance and an **Invoice due date** at least one day before today's business date. Leave it unpaid.
2. In **Settings → Automations**, set **IANA timezone** to `Asia/Kolkata` and click **Save timezone**. Existing businesses start with UTC. Disable enabled schedules before changing this setting.
3. Select **New rule** and name it **Weekday invoice follow-up**. Pick the same warehouse, **Overdue invoices on a schedule**, **Fixture Customer A**, **Days overdue** `1`, and **Minimum outstanding balance** `25.00`. Set **Run at** to **09:00** and check **Weekdays only**.
4. Choose **In-app notification** and **Flag invoice for collection review**. Click **Dry run** to see the current matches, planned actions and next local occurrence. Click **Save draft → Enable rule**.
5. After the scheduled time, click **Refresh history** and expand **Attempts** for the affected jobs. Return to the sale in **Billing → Sales** to see **Collection review requested**. The flag is separate from the payment, order and fulfillment states.

The invoice scan uses bills with an invoice reference, outstanding balance and qualifying due date in the selected warehouse and customer scope. It includes billed legacy sales in the default warehouse, including legacy sales whose order status is Pending. Cancelled sales, bills due that day, fully paid bills and bills outside the filters are skipped. Over 100 matches stop the whole scan with instructions to narrow the rule.

## Email, webhooks and recovery

- For test delivery, run `node scripts/workspace-connections.cjs configure` and `node scripts/workspace-webhooks.cjs configure` in the enhancement workspace, then restart the app and worker so they read the local flags. This uses the existing `SEED_CONNECTION_KEYS`, `SEED_CONNECTION_ACTIVE_KEY`, `SEED_WEBHOOK_LOCAL_RECEIVER`, and `SEED_WEBHOOK_LOCAL_MAIL` settings. The verified synthetic owner can select their `@seed.test` email. Read accepted mail at `http://127.0.0.1:55434`. [Mailpit SMTP](https://mailpit.axllent.org/docs/configuration/smtp/) · [Supabase Auth admin lookup](https://supabase.com/docs/reference/javascript/auth-admin-getuserbyid)
- Create an active sandbox subscription in **Settings → Webhooks** and run `npm.cmd run receiver:webhooks`. Choose it under **Sandbox webhook subscription** in the rule. The rule supplies its own filters, delay and schedule. The subscription's business, warehouse, optional order restriction, administrator access, pause state, and sandbox destination still apply. Automation sends through the shared signer directly and records delivery under **Automations**. The standalone webhook worker remains available for ordinary subscriptions.
- Saving an edit creates a draft and cancels pending jobs from the previous version. **Disable rule** cancels pending and leased work that has not started. It waits for a bounded action already running to finish. Re-enabling starts a fresh version and future events. Finished effects and attempts remain in history. Use **Retry job** for a failed, retryable job on the enabled version. Each cycle has at most four attempts and the UI allows up to three manual retry cycles. Fix a scope or delivery problem before retrying.
- A schedule uses one occurrence per local day. A spring-forward gap runs at the first valid minute. A repeated fall-back time uses its first occurrence. After an outage, the worker queues the first pending occurrence and advances to the next future one. It rechecks the current outstanding balance and source scope before each action.
- Actions are independent after the rule validates its permissions and destinations. An unauthorized action applies no change. A completed alert or accepted external message cannot be recalled if permission changes later. Webhook retries reuse the signed event ID. Email retries reuse the SMTP Message-ID, which does not guarantee recipient-side deduplication after a crash or ambiguous SMTP response. Rule output cannot trigger other rules.

Run `npm.cmd run test:automations` for database and timezone scenarios. To include real local Mailpit and webhook delivery, stop any sample receiver already bound to port 55440, set `$env:SEED_AUTOMATION_TEST_DELIVERY = '1'`, then run the same suite. Tests start their own signed loopback receiver.
