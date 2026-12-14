# Manually test the SEED features

Use synthetic records in the enhancement workspace. Start with the [local setup](readiness-guide.md#start-the-local-app). Open **http://127.0.0.1:3000/login**, enter **9876500001**, click **Log In**, enter **123456**, and click **Verify**. Choose **Fixture Shop A** in the sidebar business switcher. Use another browser profile for Sam Fixture (**9876500002**) or the Shop B owner (**9876500003**). Both use the same local test code.

Create a fresh warehouse with a unique code for each stock exercise. Use **Fixture Item A** and **Fixture Customer A** unless specified. Write down on-hand, reserved, and available quantities before an action so you can compare the result. The [full QA report](final-qa-report.md) explains which exercises were checked and where results still need external verification.

## 1. Warehouse restrictions

1. Open **Inventory → Warehouse management** and create two warehouses, such as **QA visible** and **QA hidden**. Under **Receive stock**, receive five units of Fixture Item A into each.
2. In **Staff access**, select Sam Fixture and **QA visible** as the **Access warehouse**. Give Sam **View** and click **Save access**.
3. Sign in as Sam in the other browser, search **Inventory** for Fixture Item A, and click **Export CSV**. Check that only granted warehouse rows appear. Paste the owner’s **QA hidden** inventory or export link. Access must be denied.
4. Add **Transfer** and **View** for both warehouses. Test a transfer of two units. The source loses two, the destination gains two, and one movement leg is recorded at each end. Remove Transfer at one end and try again. Both balances should stay unchanged.

## 2. Multichannel sales

1. Open **Billing → Channels**. Enter **Channel name**, a unique lowercase **Channel key**, and **Fixture Customer A** as the customer account. Click **Create fixture channel**.
2. Map external location **ONLINE** to your test warehouse. With the SKU mapping still missing, use **Use sample order → Preview import → Submit fixture event**. Expect a recoverable mapping issue and no sale.
3. Map **FIXTURE-001** to **Fixture Item A**, click **Save SKU mapping → Retry event**, then resubmit the same source event. Expect one sale at INR 199.00, one confirmation event, and one allocation. With enough available stock, reserved rises by two and on-hand stays the same.
4. Use **Channel orders → Packing & shipments**, then **Reconcile stock now → Refresh channel → Download fixture JSON** after the worker processes exports. The JSON is a record of a local publication. [Channel setup](channels.md)

## 3. Packages, slips, and shipment status

1. Open **Inventory → Orders & backorders → Fulfillment orders**, select a warehouse, and confirm an order for two available units. Follow the order’s **Packing & shipments** link.
2. Enter two units and click **Create draft package**, then **Preview packing slip**. Select **Package action → Mark packed**. **Print packing slip** now opens the issued revision with two units. Neither operation reduces physical stock.
3. Select **Ship package**, enter a shipping date, carrier, and unique tracking number, and submit. Open **Find a shipment** and search the exact tracking number. On-hand and order reservations decrease by two once.
4. Use **Record delivery** to deliver one unit, then the other. Try delivering more than the remaining quantity and check it fails. Use Sam’s ungranted session to open the slip URL and verify access is denied. View the successful operations in **Package history**.

## 4. Visual packing geometry

1. Under **Inventory → Packing & shipments → Packing setup**, select your warehouse and product. Save verified measurements **80 × 40 × 30 mm**, mass **100 g**, and fixed orientation.
2. Save an active carton with internal dimensions **180 × 100 × 50 mm**, **5 mm** wall cushioning, **50 g** empty mass, **10 g** cushioning mass, and a **1000 g** gross capacity.
3. Create a draft package for four allocated units. Expand **Packing recommendations → Generate recommendations**, choose the carton, and click **Save recommendation**. Expect four placements, **42.7%** volume utilization, and **460 g** gross mass.
4. In **Edit placements manually**, try an overlapping placement and click **Validate and save placements**. Check the rejection. Edit the draft quantity and check that the old plan remains in history and is marked stale. No physical stock should move. [Packing examples](packing-recommendations.md)

## 5. Mixed orders and dropshipment

1. In **Parties**, give an active customer a shipping address. Open **Billing → Sales**, choose the customer and warehouse, add one **Warehouse** line and one **Supplier dropship** line, then click **Confirm sale**.
2. In **Billing → Supplier purchasing**, use the supplier line, choose **Fixture Supplier A**, and click **Create dropship PO** for one unit at **60.00** with zero tax and discount.
3. **Confirm quantity**, then **Record dispatch** with a carrier, tracking number, and unique supplier reference. Repeat the same reference and values. Expect one supplier shipment and one payable for **60.00**, with no stock movement for the supplier line.
4. Dispatch the warehouse line from **Packing & shipments**. Compare order, fulfillment, and paid/balance displays. Try a supplier dispatch above confirmed quantity and verify it is rejected. [Full mixed-order walkthrough](readiness-guide.md#walk-through-a-warehouse-order-and-invoice)

## 6. Backorders and replenishment

1. Receive five units into a fresh warehouse. In **Inventory → Orders & backorders → Fulfillment orders**, confirm an order for eight. **Backorder queue** should show five allocated and three outstanding.
2. Open **Purchase receiving**, open a replenishment order for five, and enter three as **Receipt quantity**. Click **Preview receipt allocation → Post receipt**. The replenishment now shows three received and two still due. The fulfillment order shows eight allocated and none outstanding.
3. In **Fulfillment orders**, choose **Dispatch** under **Line action** and dispatch two. Confirm two fulfilled and six still allocated. An attempt to receive more than the remaining two must fail. Check one IN and one OUT movement.

## 7. Shopify and marketplaces

1. Without marketplace credentials, complete [the local fixture channel test](#2-multichannel-sales) and confirm **Settings → Connections → Shopify development store** displays the setup requirements.
2. With a dedicated Shopify development store, follow the credential and app-install instructions. In that panel enter the canonical test domain and click **Connect Shopify → Test connection**.
3. In **Billing → Channels**, create the Shopify channel and map the variant and location. Keep provider writes off at first. Click **Preview Shopify order → Import Shopify order** on a test order. Import it again and confirm one linked SEED sale.
4. In the test store, enable one publication setting at a time and check Shopify’s stock or tracking after a local dispatch. Unknown mappings should show an exception. Amazon and WooCommerce have no connected adapter here. [Shopify setup](shopify.md)

## 8. EDI exchange

1. Set **SEED_EDI_TEST_ENABLED=1** in the local app environment and start the EDI worker. In **Settings → EDI exchanges**, create a test partner with **SEED sender ID** SEED-TEST, **Partner ID** 3PL-TEST, **Partner location code** DC-01, the default warehouse, and Fixture Customer A.
2. Map **PARTNER-SKU** to Fixture Item A. Click **Save mapping version → Resume partner**. Upload [the fixture JSON](../tests/fixtures/edi-order.json), click **Queue fixture import**, and refresh after the worker runs. Expect one INR 40.87 sale and up to two allocated units.
3. Select the sale under **Outbound preview**, then **Create preview → Approve and queue**. When the result says **Awaiting acknowledgment**, click **Queue test acceptance**. Refresh and inspect the acknowledgment history.
4. Submit the same input again and verify no second receivable. Try the raw file URL as an unauthorized user and verify denial. The test exchange uses a local mailbox. [EDI commands and setup](edi.md)

## 9. Document templates and PDF

1. Open **Billing → Documents**, select **Invoice**, and pick a layout in **Template gallery**. Create a uniquely named template, change the heading, save it, and check the sample preview.
2. Under **Issue a document**, choose the warehouse and a test sale. Click **Issue document**, open the issued copy and click **Download PDF**. Check the heading, issue number, quantities, and totals.
3. Change the template and issue a replacement with a reason. The first document keeps its old values and is marked superseded. Stock and payment stay unchanged. Open the first document’s URL from a different business to verify access denial.

## 10. Reporting tags and CSV export

1. Open **Analytics → Manage tags**. Create **QA Region** for sales, choose **Allow multiple values**, and add **North** and **South**.
2. In **Assign tags**, select the record type and warehouse, choose a test sale, select both values, and click **Save tags**.
3. In **Tagged reports**, select sales and the same warehouse, set **First grouping** to QA Region, and click **Run report**. The sale appears once in **North + South**. **Export groups CSV** should match.
4. Rename a value and inspect **Tags at assignment** in **Export records CSV**. It retains the old assigned text. Sam must be denied an export for a warehouse without a View grant.

## 11. Automation

1. Start the automation worker. Give a test warehouse five available units. Go to **Settings → Automations → New rule**.
2. Select **Stock crosses a low threshold**, threshold **3**, the warehouse and Fixture Item A. Choose **In-app notification**. Use **Sample low-stock event → Dry run**, then **Save draft → Enable rule**.
3. Transfer three units out. In **Refresh history**, check one condition match and one notification. Decrease stock further while already below the threshold and check it does not generate another crossing notification.
4. **Disable rule** and confirm pending work stops. For a scheduled overdue invoice scan, follow the schedule and Mailpit examples. [Automation tests](automations.md)

## 12. Connections

1. Set up the [isolated local adapter](feature-workspace.md#connections). In **Settings → Connections**, enter a **Local account name** and click **Authorize local test account → Approve local access**.
2. Click **Test connection** and check health and the last check time. Use **Pause → Resume → Disconnect → Confirm disconnect**. The record remains, and disconnected credentials cannot run new work.
3. Open the same page as Sam to verify management is denied. Use the local API-key instructions in the setup note to check rotation. Shopify connections require the sandbox from feature 7.

## 13. External tabs

1. Start the [loopback HTTPS fixture](external-tabs.md#local-https-fixture). Open **Settings → External tabs** and add a label and **https://127.0.0.1:55441/embed**. Select **Embed in SEED** and **All active business members**, then **Add tab**.
2. Open the new sidebar entry. The fixture should display **Consenting external page**, **No referrer**, and **Parent access blocked**. Create another tab for the fixture’s **/blocked** page to verify the **Open externally** fallback.
3. Restrict a tab to the owner and try the viewer and frame URLs as Sam. Both should reject access. Disable the tab as owner and check it disappears from navigation.

## 14. Customer portal

1. In **Parties**, add a customer if needed. Under **Settings → Customer portal**, search for and select that customer.
2. Enter a synthetic **Customer email**, such as **qa-customer@example.test**, and click **Save customer email**. Click **Create invitation** and open the private link in a separate browser profile. Click **Email me a verification link**.
3. In local Mailpit on port **55434**, find the message and open its verification link in the same profile. Open **Orders**, **Shipments**, and **Invoices**. Staff can use **Publish invoice** to make an issued copy visible. Click **Download PDF** and check access is limited to that customer.
4. Change the **Customer email** as staff and save it. The old link and member access should be revoked while the issued invoice remains.
5. With a Stripe sandbox configured, click **Pay invoice**, complete the test payment, and replay the sandbox webhook. Expect one receipt and the updated balance. [Portal and Stripe instructions](customer-portal.md)

## 15. Warehouse PWA and native app

1. Open **Inventory → Warehouse mobile**. Sign in as Sam, select the granted warehouse, and use **Search products** or **Barcode or exact SKU → Use code**.
2. In **Orders**, choose an allocated order, pick units, save a draft and mark it packed. Dispatch it from **Shipments**. When a reply is interrupted, reconnect and check the existing operation before retrying. Verify a single dispatch. Offline mode should hide private data and prevent stock writes.
3. On a native Android or iOS development build, repeat the exercise in **SEED Warehouse Staff**. On a second installation, open **Devices → Revoke device** for the first device. The first must return to sign-in when it refreshes. Test camera permission and generic push previews on suitable physical devices. [PWA setup](staff-mobile.md) · [Native setup](native-warehouse.md)

## 16. Finance formulas

1. In **Settings → Finance formulas**, pick the warehouse and **Customer discount**. Click **Load example**, set **Line subtotal** to **1000.00**, **Quantity** to **1**, check **Eligible line**, and click **Test formula**. Expect **100.00**.
2. **Save draft → Publish version 1**. Confirm a sale at **1000.00** with zero tax, blank explicit discount, and an eligible zero-catalog-discount product. Expect **900.00** and an applied-calculation entry. Repeat with an explicit discount of zero to check precedence.
3. For **Monthly overdue fee**, load the example and test **1000.00** principal, 15 days overdue, and a **25.00** cap. Expect **20.00**. Preview and post it on a qualifying unpaid sale, then try again that month. There must be one fee and a separate fee balance. [Formula examples](finance-formulas.md)

## 17. Webhooks

1. Start the local receiver and webhook worker. In **Settings → Webhooks**, enter the name, warehouse, event and the local signing secret. Use **http://127.0.0.1:55440/retry** and click **Create subscription**.
2. Click **Pause → Schedule test**. It should be held. Click **Resume → Refresh history**. The first fixture attempt returns a temporary error. The retry should be accepted with the same event ID.
3. Click **Replay delivery** and expand **Attempts**. The receiver retains one effect for the event ID. Try an unapproved destination and confirm validation rejects it. [Receiver setup](webhooks.md)

## Check adjacent legacy features

Open **Businesses** and use the sidebar switcher to compare Shop A and Shop B. Check the selected business in **Settings** and add a synthetic party and address in **Parties**. In **Billing**, compare a historical sale and its posted quantities with a new warehouse-backed order. The automated legacy suite covers sales, purchases, payments, returns, balances, and warehouse scoping through server actions. Dashboard collections still contain sample widgets, and older backend-only catalog and accounting actions have no complete sidebar workflow to test manually.
