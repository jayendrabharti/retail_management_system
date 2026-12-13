# Finance formulas

Use the [isolated enhancement setup](feature-workspace.md#start-the-local-services). No new dependencies, credentials, or environment variables are required.

```powershell
Set-Location '<path-to-enhancement-checkout>'
npx.cmd --no-install prisma generate
npm.cmd run db:migrate
npm.cmd run fixture:auth
npm.cmd run dev:workspace
```

Run `npm.cmd run worker:automations` in a second terminal in the same directory for scheduled fees. The existing `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SECRET_ROLE_KEY` point to the isolated services.

## Expression syntax

SEED uses typed JSON expressions. An operator is the first element in an array, followed by its arguments. Put named inputs and decimal constants in double quotes. Boolean literals are `true` and `false`. The root must return a decimal money amount. The editor accepts SEED syntax only. [Zoho Deluge overview](https://www.zoho.com/deluge/help/)

| Operations | Inputs and result |
|---|---|
| `+`, `-`, `*`, `/`, `min`, `max` | Two decimals return one decimal |
| `<`, `<=`, `>`, `>=`, `=` | Two decimals return a boolean |
| `and`, `or`, `not` | Two booleans for `and` and `or`, one for `not`. All return a boolean |
| `if` | A boolean condition and two branches of the same type. Only the chosen branch runs |

The discount inputs are `subtotal` in currency units before tax, `quantity` in whole units, and `eligible` as a boolean. The fee inputs are `balance` for unpaid invoice principal, `daysOverdue` in whole days, and the booleans `overdue` and `alreadyCharged`. Dates, invoice records, and customer scope are resolved by SEED’s application services.

Expressions are limited to 4,096 UTF-8 bytes, 64 nodes, and 10 nesting levels. Decimal literals allow up to ten integer and twelve fractional digits. Monetary inputs have up to nine integer and two fractional digits. Quantity and days overdue are capped at 1,000,000. Calculations use 40 significant decimal digits and reject intermediate magnitude above `999999999999.999999999999`. The final amount rounds half-up to two places. Division by zero, invalid types, negative results, and results exceeding principal, subtotal, or the configured fee limit fail. The evaluator can only read its declared inputs and has no code execution, database, filesystem, or network interface.

## Example 1 · 10% customer discount

```json
["if", "eligible", ["*", "subtotal", "0.10"], "0"]
```

1. Sign in to Fixture Shop A as `9876500001` with local OTP `123456`. Open **Settings → Finance formulas**. Choose a warehouse and **Customer discount**.
2. Enter a **Formula name**, optionally select **Eligible customer**, and paste the expression or click **Load example**. Set **Line subtotal** to `1000.00`, **Quantity** to `1`, and check **Eligible line**. **Test formula** returns `100.00`. **Calculation details** shows the inputs and evaluated operations.
3. Click **Save draft → Publish version 1**. In **Billing → Sales → New sale**, use that warehouse and customer. Add one unit priced at `1000.00`, set **Sale tax %** to `0`, and leave **Sale discount %** blank. Choose a product with zero catalog discount. Click **Confirm sale**.
4. The sale total is `900.00`. Expand **Formula calculations and overdue fees** on that sale, or **Recent applied calculations** in Settings, to inspect the formula version, inputs, and amount.

An explicit line discount, including zero, takes precedence. The catalog discount applies next when nonzero. The published customer formula applies only to remaining eligible new manual sale lines in that warehouse. It calculates a pre-tax line amount. The shared billing service calculates tax on the discounted amount. On an authorized quantity cancellation, the original formula discount is prorated to the remaining units and rounded to cents, up to the remaining subtotal. The original application and issued documents remain available for audit. Channel imports and legacy billing retain their existing pricing paths.

## Example 2 · 2% monthly overdue fee capped at 25.00

```json
["if", ["and", "overdue", ["not", "alreadyCharged"]], ["min", ["*", "balance", "0.02"], "25.00"], "0"]
```

1. In **Finance formulas**, choose the warehouse and **Monthly overdue fee**. Enter a name, paste the expression, and set **Maximum fee** to `25.00`.
2. Enter `1000.00` for **Unpaid principal** and `15` for **Days overdue**. **Test formula** returns `20.00`. A balance of zero, zero days overdue, or **Already charged this period** checked each gives `0.00`.
3. Click **Save draft → Publish version 1**. In **Billing → Sales**, create or open an unpaid native sale with a past **Invoice due date**. Expand **Formula calculations and overdue fees → Preview overdue fee**. Inspect the amount, period, principal, and rule version, then click **Post overdue fee**. The dedicated fee balance appears beneath the original sale balance. Use **Fee cash payment → Record fee payment** for a separate fee receipt.
4. For scheduled application, open **Settings → Automations**, choose **Overdue invoices on a schedule** for that warehouse, and check **Post configured monthly overdue fee**. Set the schedule, save the draft and enable it. Its **Execution history** reports whether each charge posted, was skipped, or failed.

The fee base is unpaid invoice principal. The charge posts once per sale and current calendar month in the configured business timezone, including across policy changes, concurrent requests and worker retries. A scheduled job delayed into a later month skips its original month. A balance or formula change between Billing preview and approval requires a fresh quote. Charges post to receivables and **Overdue Fee Revenue** through the shared ledger. Fee cash receipts reduce the fee balance separately. Invoice totals, issued documents, tax and fulfillment calculations retain their original treatment.

## Versions and recovery

Saving appends an immutable draft and leaves the active version in use. Publishing activates the latest draft. **Revert to version N** selects a previously published version for future calculations. **Deactivate formula** prevents new applications. Existing invoices, application records, receipts and audit history stay available. Disable an automation rule as well to cancel its pending work, or leave it enabled to record a skipped fee while the policy is inactive. An authorized action already in progress may finish before deactivation returns.

Start testing with `npm.cmd run test:formulas`. Fee reversal, refunds of fee receipts, and inclusion of fee balances in principal invoice aging reports are outside this workflow.
