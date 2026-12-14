# Commerce channels

Run these commands from the enhancement checkout with the [isolated local services](feature-workspace.md#start-the-local-services). The existing PostgreSQL and Supabase guards apply to the channel worker and tests.

```powershell
Set-Location '<path-to-enhancement-checkout>'
npx.cmd --no-install prisma generate
npm.cmd run db:migrate
npm.cmd run fixture:auth
npm.cmd run dev:workspace
```

In a second terminal from the enhancement directory, run `npm.cmd run worker:channels`. Use `npm.cmd run worker:channels -- --once` to drain pending fixture events and currently due publications and reconcile stock once. The worker accepts `--once --business <business-id>` to limit an isolated test run. It uses the existing `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SECRET_ROLE_KEY`. Keep `GMAIL_USER` and `GMAIL_PASS` blank in this workspace. Fixture mode needs no commerce credentials or external scheduler.

## Set up and import

1. Sign in as the isolated fixture owner at `http://127.0.0.1:3000/login` using `9876500001` and `123456`. Select **Fixture Shop A**. Open **Billing → Channels**.
2. Enter a **Channel name**, lowercase **Channel key**, and an active **Customer account**. Choose **Fixture Customer A** for the local sample. Click **Create fixture channel**.
3. Under **Mappings**, map **External SKU** `FIXTURE-001` to **Fixture Item A** using **Save SKU mapping**. Map **External location** `ONLINE` to **Default warehouse** using **Save location mapping**. **Buffer** is kept back from publication, and **Quota** caps the posted quantity for each SKU at this location. The shared allocator still controls every reservation.
4. Under **Import fixture event**, click **Use sample order → Preview import**. The two-unit example at 100.00 per unit, 10% discount, 5% tax, and 10.00 shipping totals INR 199.00. Preview checks the mappings and totals with no database mutation. Click **Submit fixture event**. Keep the JSON and submit again to see the same inbox entry and sale.
5. Use **Inbound inbox → View source** to inspect the saved event. To exercise the missing-SKU path, use a new channel with the location mapped and submit the sample before saving the SKU mapping. Save that mapping, then choose **Retry event**. Unknown locations and explicit status aliases can be corrected the same way. For a wrong currency, incorrect total, or conflicting revision, submit a corrected snapshot using a new event ID and the next revision. **Discard event** keeps an audit row and closes the inbox entry.
6. Use **Channel orders** to filter by **Order reference** or **Order state**. The row displays source revision, allocation, dispatch and payment separately. **Packing & shipments** opens the existing warehouse workflow for the order.
7. Use **Inventory and shipment exports → Reconcile stock now** to enqueue changed quantities. **Refresh channel** shows the next run, last attempt and current result. **Download fixture JSON** exports an authorized immutable event with its ID, creation time and sequence. A processed fixture export is ready to download. It has not been delivered to a marketplace.

## Shared contract and ownership

Version 1 accepts one JSON event per submission with `version`, `eventId`, `orderId`, `revision` and `status`. Confirmed events require `order` with `locationId`, `currency`, ISO timestamp `orderedAt`, `shippingAmount`, `declaredTotal`, a structured `shipping` address, and line IDs, SKUs, quantities, unit prices, tax rates and discount rates. The sample button provides the complete shape. Cancellation can omit `order`. Each channel has an immutable ID and optional same-business connection reference for a future adapter. Event IDs and order IDs are unique within their channel, and revisions are ordered within the external order. Send full snapshots on every confirmed revision. Use a new event ID and monotonically increasing integer revision when the source changes. Same-revision conflicts go to review. A cancellation that arrives first retains the order ID without creating a sale.

The channel supplies the order identity, requested quantities, line pricing, and ship-to address. Prices use SEED’s line-based two-decimal rounding. Discount is applied before tax. Shipping is added as the final supplied charge. The declared total must match and the currency must equal the business currency. Before any active packing draft or dispatch, source revisions can change quantities, prices, or shipping without creating a second sale. An applied line keeps its product and external line ID, and an order keeps its original location and customer account. Existing payments or issued invoices require accounting review before monetary changes. Payments remain owned by SEED’s billing workflow.

SEED owns physical stock, reservations, allocation and shipments. Orders create reservations under the same stock lock as other orders. Dispatch is the existing stock-deducting operation. One local product per external order line and one mapped warehouse per location are required in this version. Publishable quantity is `max(0, on hand − reserved − buffer)`, capped by the optional quota. The quota is a publication cap, and each local allocation checks shared stock even when the same stock was shown on multiple channels. Inventory exports supersede older queued versions. Shipment versions are assigned per package or direct dispatch line. External receivers should apply only higher sequences for each subject. [PostgreSQL transaction locks](https://www.postgresql.org/docs/17/explicit-locking.html)

## Delay and recovery

The worker polls pending inbox entries and the durable export queue when idle and reconciles stock approximately every 15 seconds while active. A manual reconcile queues changed inventory immediately. Packing and dispatch updates enqueue shipment snapshots in the same stock transaction. The queue uses the existing lease recovery and retry limits. A worker that is stopped, a paused channel, inventory reconciliation errors, or a stale authorization can delay work. **Pause channel** holds pending work. **Resume channel** releases it. Re-save **Edit channel → Save channel** as an active business administrator if the former operator loses access. Use **Retry publication** for final export failures.

Cancellation preserves dispatched units and releases only unfulfilled, unpacked demand. If packed units remain, the order shows a cancellation exception and further packing or dispatch is held. Unpack or cancel the unshipped package through **Packing & shipments**, then retry the same inbox entry. Use the existing return and document correction workflows for goods already dispatched or invoices already issued. Update the mappings before reconciling discrepancies. Leave the migration and stored rows in place if turning channel processing off.

Before adding a live adapter, implement provider-specific authentication, shipment and stock field translation, and acknowledgement. Bind the channel to a verified same-business connection. Use the connection registry’s generation/scopes and guarded execution before doing external work. Preserve source identity and use the versioned snapshots and local allocation rules. No provider API or credential is exercised by the fixture worker.
