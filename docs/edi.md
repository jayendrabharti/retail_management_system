# EDI exchanges

SEED's EDI workspace currently supports an isolated local test partner. `SEED-EDI-FIXTURE/1` is a versioned UTF-8 JSON fixture format with a mailbox in PostgreSQL. It does not contact a provider or certify X12, EDIFACT, AS2, SFTP, or a partner API. Use synthetic files only. No partner guide, sample exchange, provider credentials, or acknowledgment agreement was supplied.

## Start the isolated workspace

Start the [enhancement database and Supabase services](feature-workspace.md#start-the-local-services). From PowerShell run:

```powershell
Set-Location '<path-to-enhancement-checkout>'
npx.cmd --no-install prisma generate
npm.cmd run db:migrate
npm.cmd run fixture:auth
$env:SEED_EDI_TEST_ENABLED = '1'
npm.cmd run dev:workspace
```

In a second PowerShell terminal in the same directory:

```powershell
$env:SEED_EDI_TEST_ENABLED = '1'
npm.cmd run worker:edi
```

The app uses `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SECRET_ROLE_KEY`. Leave `GMAIL_USER` and `GMAIL_PASS` unset. The worker verifies both PostgreSQL destinations and the workspace marker and requires the configured local Auth URL. Queued jobs resolve the initiating user's permissions in PostgreSQL, so worker and database fixture tests can run while the Auth server is stopped. Browser sign-in still uses local Supabase. The fixture mailbox needs no partner credentials. Run a one-shot worker for Shop A with `npm.cmd run worker:edi -- --once --business demo-local-auth-business-a`.

## Configure a test partner and exchange documents

1. Sign in to Fixture Shop A as its owner. Open **Settings → EDI exchanges**. Create a test partner with **SEED sender ID** `SEED-TEST`, **Partner ID** `3PL-TEST`, and **Partner location code** `DC-01`. Select the default warehouse, **Fixture Customer A**, and optionally **Fixture Supplier A** for outbound purchase orders. Set the acknowledgment deadline to 60 seconds or use a short deadline for the recovery exercise. The profile's routing and envelope IDs are fixed after creation. Use a separate profile with new routing IDs for a changed agreement.
2. In **Item mapping**, set **Partner SKU** to `PARTNER-SKU` and choose **Fixture Item A**. Click **Add or replace SKU**, then **Save mapping version** and **Resume partner**. One version pairs each external SKU with one distinct tracked product. Saving a version leaves the original mapping attached to existing messages.
3. Under **Import a local fixture**, choose [edi-order.json](../tests/fixtures/edi-order.json) or paste its contents under **Fixture text**. Click **Queue fixture import** and **Refresh messages** after the worker runs. Open **View message**. The fixture books INR 40.87 once, including INR 2.50 discount and INR 3.37 tax. It allocates two units when stock is available. It creates backorder demand for any shortage. Physical stock moves only through the existing dispatch workflow.
4. In **Outbound preview**, choose a sale, a purchase for the selected vendor, an issued invoice, or a shipped package's shipment or status. Click **Create preview**. Review **Document preview** and optionally **Download raw fixture**. Click **Approve and queue**. The worker writes a durable receipt in the local test mailbox. Existing invoice issuance and package dispatch do their usual work independently of EDI.
5. Refresh until the message says **Awaiting acknowledgment**. Use **Queue test acceptance** or **Queue test rejection**, or import an ACK fixture with the matching original control ID and SHA-256 digest. Only a matching receipt can be acknowledged. Open **Validation and acknowledgment history** and **Worker attempts** to investigate.
6. In **Message history**, select **Exceptions only** to show validation failures, overdue acknowledgments and rejections. For an unknown SKU, save a new mapping version, open the exception, select **Use latest mapping version**, and click **Retry message**. If a matched invoice or package was missing, choose it in **Replace selected SEED source**. Malformed or conflicting content needs a corrected fixture with a new control ID. A timeout can accept a late acknowledgment or be retried with the same control ID and payload. A rejection is a terminal response for that snapshot. Correct the source and preview it again.

## Local agreement and safeguards

- Inbound orders create a SEED sale for the profile's customer and location. They use positive whole units, the business currency, source line amounts and reconciled totals. Inbound taxes and discounts are explicit amounts. The fixture's inbound order rules exclude freight, rounding adjustments, amendments, cancellations and payment signals. The source order identifier remains in exchange history. A second control for an identical applied business document is recorded as a duplicate. A second control with changed content under that ID goes to review.
- Inbound invoice, shipment and status fixtures match an explicitly selected issued invoice or shipped package. The validator checks document and line IDs, quantities, SKU mappings, totals or tracking details, as applicable. An exact return of a sent snapshot can match that version after a mapping or package status changes. The resulting history links to the sent message. These matches create no additional invoice, payment, receiving, delivery, or dispatch side effects. The fixture gives the delivered status a separate document ID so both shipped and delivered updates can be matched. A previously saved delivered preview retains its historical reference. The outbound order types share a local envelope kind with distinct SEED sale and purchase reference prefixes.
- The worker uses the same durable queue, lease recovery and bounded retries as other integrations. Approval binds to the saved snapshot. Replay preserves the control ID and digest, and the mailbox deduplicates logical receipts. Validation errors and missing acknowledgments require operator review. A timed-out acknowledgment remains diagnosable after a worker restart.
- Partner administration and raw downloads require an active business administrator. The profile binds the warehouse and party scope. Background jobs recheck the initiating operator and scope. Raw bodies are private attachments and automatically become unavailable after seven days. The worker clears expired raw text and keeps the control ID, digest, quantities and totals, links, and validation history. To suspend processing, click **Pause partner**. To disable new exchanges globally, set `SEED_EDI_TEST_ENABLED=0` and restart the app and worker. Keep the EDI migration and message history in place. Resolve stock or accounting corrections through the source order workflow.

## Partner decisions required before certification

| Supply | Why it matters |
|---|---|
| Partner name, onboarding contact, sandbox, credentials/certificates, endpoint, and transport agreement | Determines the supported transport, credential storage, verification and rotation. For AS2, agree AS2 IDs, signing/encryption, certificate exchange and synchronous or asynchronous MDN behavior. [RFC 4130](https://www.rfc-editor.org/rfc/rfc4130.html) |
| Licensed implementation guide and companion guide, exact version, transaction types and direction, plus accepted and rejected samples | Determines envelopes, qualifiers, segment requirements, and the exact semantics of order, invoice, shipment and status exchanges. [X12 transaction sets](https://x12.org/products/transaction-sets) · [X12 supply chain flow](https://x12.org/flow/supply-chain) |
| Sender/receiver identifiers, control-number ownership, SKU/GTIN, UOM, warehouse/party identifiers, and order/line/carton references | Determines which SEED records may be matched and how duplicate and changed orders are distinguished. |
| Currency, terms, tax, freight and rounding rules, and posting or receiving ownership | Determines when incoming documents reconcile existing records and when an authorized business operation is required. |
| Transport and functional acknowledgment formats, correlation, deadlines, replay rules, and certification cases | Determines delivery evidence, rejection recovery and which result goes back to the sender. [X12 functional acknowledgment example](https://x12.org/examples/004010x363/example-01-basic-functional-acknowledgment-accepted) |

After those decisions, add the named provider adapter and test the partner's agreed examples end to end in its sandbox. `npm.cmd run test:edi` verifies only the local fixture exchange, isolated database, and actual SEED business services.
