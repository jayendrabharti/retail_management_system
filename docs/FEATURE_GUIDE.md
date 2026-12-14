# SEED complete feature guide

Use this guide to locate each feature, try it in the isolated workspace and identify the remaining acceptance step. The [QA report](QA_REPORT.md) records the test evidence. The [technical architecture](TECHNICAL_ARCHITECTURE.md) describes the shared authorization and persistence patterns.

## 1. Warehouse restrictions

Separate each business and warehouse so stock and private exports follow assigned responsibilities.

- **Routes** `/inventory`, `/inventory/export`, `/analytics/export`.
- **Implementation** `actions/warehouses.ts`, `lib/warehouse-access.ts`.
- **Core data** `BusinessUser`, `Warehouse`, `WarehouseGrant`, `Inventory`.
- **Configuration and dependencies** Keep active business memberships and approve View, Receive, Pack and Transfer separately. Owner setup precedes staff use.

1. Open Inventory as an owner and create or select a warehouse.
2. Grant the staff member the intended permissions.
3. Sign in as staff and check warehouse selection, navigation and scoped exports.

**Status and verification** Implemented. PostgreSQL and Chrome covered grants, transfers and direct-route denial. Verify deployed roles and storage.

## 2. Backorders

Track demand that cannot yet be allocated so new receipts fill the correct open orders.

- **Routes** `/inventory/orders`.
- **Implementation** `actions/order-workflow.ts`, `lib/order-allocation.ts`.
- **Core data** `FulfillmentOrderLine`, `ReplenishmentOrderLine`, `OrderAllocationEvent`.
- **Configuration and dependencies** Use tracked stock and a visible warehouse. Receiving and fulfillment actions require the corresponding grants.

1. Create an order for more units than are available.
2. Post a partial or full replenishment receipt to that warehouse.
3. Review FIFO allocation, shortages, cancellation or a recorded override before packing.

**Status and verification** Implemented. Tests covered shortage, partial receipt, replay, FIFO and warehouse balances. Reconcile actual opening stock.

## 3. Dropshipment

Sell supplier-fulfilled stock while keeping it separate from physical warehouse availability.

- **Routes** `/inventory/orders`.
- **Implementation** `actions/dropship.ts`, `lib/commercial-money.ts`.
- **Core data** `SaleItem`, `DropshipPurchaseLine`, `SupplierShipment`, `Purchase`.
- **Configuration and dependencies** Set up the supplier and use the supplier-fulfilled option on the appropriate lines. Warehouse lines remain scoped separately.

1. Create a mixed order with warehouse and supplier lines.
2. Create and confirm the linked supplier purchase.
3. Record supplier dispatch and compare its payable and shipment with warehouse movements.

**Status and verification** Implemented. Local mixed orders proved the supplier payable and unchanged warehouse stock on supplier dispatch. Validate the actual supplier workflow.

## 4. Packages and shipments

Split an order into packages with traceable packing slips and shipment status.

- **Routes** `/inventory/packing`, `/inventory/packing/[packageId]/slip/[revision]`.
- **Implementation** `actions/packing.ts`, `lib/warehouse-packages.ts`.
- **Core data** `WarehousePackage`, `WarehousePackageItem`, `WarehousePackingSlip`, `WarehouseShipment`.
- **Configuration and dependencies** Use allocated lines and an authorized packing operator. Verify the intended printer and carrier process before rollout.

1. Select an order and pack an allowed subset of the allocated units.
2. Issue a packing slip for the package.
3. Record dispatch and delivery and reconcile shipment IDs and movements.

**Status and verification** Implemented. Local scenarios covered split packing, slips, private access and replay. Physical dispatch and carrier process remain open.

## 5. Document templates

Create repeatable invoice and slip layouts and preserve each issued copy as a snapshot.

- **Routes** `/bills/documents`, `/bills/documents/[documentId]`.
- **Implementation** `actions/documents.ts`, `lib/document-layout.ts`, `lib/private-document-response.ts`.
- **Core data** `DocumentTemplate`, `DocumentDefault`, `IssuedDocument`.
- **Configuration and dependencies** Business administration controls defaults and versions. Install Chromium for server-rendered PDF if included in rollout.

1. Open Billing, then Documents, and define or select a template.
2. Publish the intended version and select a default.
3. Issue the document against an eligible sale or package and open the permitted print or download route.

**Status and verification** Implemented. Tests covered templates, immutable issuance, reissue and access. Verify the merchant layout and print margins.

## 6. Reporting tags

Classify transactions for business-specific reports while preserving historical assignments.

- **Routes** `/analytics`, `/analytics/export`.
- **Implementation** `actions/reporting-tags.ts`, `lib/tagged-report.ts`.
- **Core data** `ReportingTagCategory`, `ReportingTagValue`, `ReportingTagSet`, `ReportingTagRevision`.
- **Configuration and dependencies** Agree on dimensions and values with reporting staff. Exports use business and warehouse scope.

1. Define a tag category and its values in Analytics.
2. Assign values to supported records and apply a report filter.
3. Export CSV and compare selected records and totals with the report.

**Status and verification** Implemented. Tests covered historical assignments, authorized totals, CSV and avoidance of double counts. Merchant dimensions remain open.

## 7. Connections

Bind provider credentials to one business and manage authorization, expiry and rotation.

- **Routes** `/settings/connections`, `/settings/connections/callback/[provider]`.
- **Implementation** `actions/connections.ts`, `lib/connections/authorization.ts`, `lib/connections/credential-vault.ts`.
- **Core data** `IntegrationConnection`, `IntegrationCredential`, `IntegrationAuthorization`.
- **Configuration and dependencies** Provision the versioned server keyring and select supported provider bindings. Local fixture credentials work only in guarded services.

1. Open Settings, then Connections, as an administrator.
2. Add the binding and complete its authorized setup or callback.
3. Verify status and use the connection screen to rotate, reauthorize or revoke access.

**Status and verification** Implemented registry. Fixture tests verified encryption, callback and tenant controls. Real provider authorization and scopes remain open.

## 8. Webhooks

Deliver signed business events with receipts and retry history so external systems can react reliably.

- **Routes** `/settings/webhooks`.
- **Implementation** `actions/webhooks.ts`, `lib/webhooks/worker.ts`, `scripts/webhook-worker.cjs`.
- **Core data** `WebhookSubscription`, `IntegrationEvent`, `IntegrationJob`, `IntegrationJobAttempt`.
- **Configuration and dependencies** Configure an approved HTTPS destination, signing credentials and a supervised worker. Use the isolated receiver and Mailpit only for local QA.

1. Create a subscription with the required events and filters.
2. Run the worker and cause an allowed event.
3. Confirm the signed delivery, inspect attempts and rehearse retry using the recorded operation.

**Status and verification** Implemented. Local receiver tests covered signing, leases, duplicates, validation and pause. Hosted egress and real recipients remain open.

## 9. Web tabs

Give selected staff shortcuts or embedded tools while limiting destinations and audiences.

- **Routes** `/settings/external-tabs`, `/external-tabs/[id]`, `/external-tabs/[id]/frame`.
- **Implementation** `actions/external-tabs.ts`, `lib/external-tabs/access.ts`, `lib/external-tabs/destination.ts`.
- **Core data** `ExternalTab`, `BusinessUser`, `WarehouseGrant`.
- **Configuration and dependencies** Add exact allowed HTTPS link and embed origins. An embedded origin must be in both configured lists and permit framing.

1. Approve the intended origins and choose link or embed mode.
2. Create a tab for an allowed audience and, when applicable, a warehouse.
3. Check access and revoked access with separate accounts.

**Status and verification** Implemented. Local tests checked destination rules, audience scope, redirects and revocation. Verify merchant framing and SSO.

## 10. Multichannel sales

Normalize external order records and manage inventory and fulfillment updates without duplicating retail postings.

- **Routes** `/bills/channels`, `/bills/channels/[channelId]/exports/[jobId]`.
- **Implementation** `actions/channels.ts`, `lib/channels/inbox.ts`, `lib/channels/publications.ts`.
- **Core data** `SalesChannel`, `ChannelSku`, `ChannelLocation`, `ChannelOrder`, `ChannelInbox`.
- **Configuration and dependencies** Map channel SKUs and locations. Agree which system owns inventory and permitted order changes. Run the channel worker.

1. Register the channel and map the incoming identifiers.
2. Preview and import an order, then resolve any held inbox record.
3. Confirm its warehouse allocation and review export or publication state.

**Status and verification** Implemented channels and isolated contracts. Tested competing imports, revisions, stock and export retries. Live synchronization varies by connector.

## 11. Marketplaces and shopping carts

Connect a configured Shopify development store so external orders, available stock and shipments can be reconciled.

- **Routes** `/bills/channels`.
- **Implementation** `actions/shopify.ts`, `lib/shopify/client.ts`, `lib/shopify/sync.ts`, `lib/shopify/publications.ts`.
- **Core data** `SalesChannel`, `ShopifySync`, `ShopifyShipment`, `IntegrationConnection`.
- **Configuration and dependencies** A same-organization Shopify development store, approved scopes, app credentials, keyring and exclusive store binding are required.

1. Provision the development store and bind it to a single business.
2. Map catalog items and locations, then preview and import sample orders.
3. Test inventory publications, fulfillment writes and recovery in the store.

**Status and verification** Partial provider coverage. Shopify provider-shaped tests passed. Live store installation and writes are pending. WooCommerce and Amazon adapters are missing.

## 12. EDI integration

Map and exchange partner-style orders, purchase documents, invoices, shipment and status messages.

- **Routes** `/settings/edi`, `/settings/edi/[partnerId]/raw/[messageId]`.
- **Implementation** `actions/edi.ts`, `lib/edi/exchange.ts`, `lib/edi/worker.ts`.
- **Core data** `EdiPartner`, `EdiMapping`, `EdiMessage`, `EdiHistory`, `EdiFixtureReceipt`.
- **Configuration and dependencies** Use a guarded fixture partner locally. Real EDI requires agreed message standards, mappings, secure transport and certification.

1. Configure a partner and versioned mapping in EDI exchanges.
2. Preview the fixture, resolve mapping errors and approve the message.
3. Inspect history, acknowledgments, dedupe state and recovery with the fixture worker.

**Status and verification** Locally implemented transport and contracts. Tests covered duplicates, restart, rollback and private access. Production transport is outstanding.

## 13. Automation

Trigger notifications and scheduled actions with recorded execution and eligibility.

- **Routes** `/settings/automations`.
- **Implementation** `actions/automations.ts`, `lib/automation/domain.ts`, `lib/automation/worker.ts`.
- **Core data** `AutomationRule`, `AutomationVersion`, `IntegrationEvent`, `IntegrationJob`, `Notification`.
- **Configuration and dependencies** Configure a business timezone, permissions and supervised execution. Hosted email delivery needs a separate accepted implementation or transport.

1. Create an event or scheduled rule and select the intended conditions.
2. Run a dry run before activating the version.
3. Observe matching records, occurrence history and retry behavior.

**Status and verification** Implemented rules. Tests covered DST, filtering, invalid inputs, dedupe and local delivery. Hosted supervision and real email remain open.

## 14. Custom functions

Use bounded, versioned finance formulas for supported discounts and overdue fees.

- **Routes** `/settings/formulas`.
- **Implementation** `actions/formulas.ts`, `lib/formulas/engine.ts`, `lib/formulas/domain.ts`.
- **Core data** `FinanceFormula`, `FinanceFormulaVersion`, `FinanceFormulaApplication`.
- **Configuration and dependencies** Approve tax, discounts, fees and precedence with finance. Use the supported expression syntax and effective timing.

1. Create a formula and validate test examples.
2. Publish an approved version with the intended scope.
3. Apply it to the eligible workflow and compare billed amounts, fees and transaction history.

**Status and verification** Implemented for constrained finance expressions. Tests covered decimal precision, role, versioning and duplicate fees. Merchant approval remains open.

## 15. Package geometry

Recommend a carton and record a layout using measured dimensions and handling constraints.

- **Routes** `/inventory/packing/setup`, `/inventory/packing`.
- **Implementation** `actions/packing-plans.ts`, `lib/packing-plans/domain.ts`, `lib/packing-plans/solver.ts`.
- **Core data** `ProductPackingMeasurement`, `PackingBoxType`, `PackagePackingPlan`.
- **Configuration and dependencies** Measure stock and cartons. Record weight, orientation and handling assumptions before creating a plan.

1. Enter product dimensions and available cartons in Packing setup.
2. Open an eligible package and generate or inspect a suggested fitting plan.
3. Check constraints, save the plan or record an authorized override, and recheck stale measurements.

**Status and verification** Implemented calculation and saved plans. Tests covered fit, overlap, rotations and limits. Physical fit and load acceptance remain open.

## 16. Customer portal

Let invited customers view authorized documents, shipment details and eligible payment options.

- **Routes** `/settings/customer-portal`, `/portal`, `/portal/join`, `/portal/invoices/[documentId]`, `/api/portal/stripe`.
- **Implementation** `actions/customer-portal.ts`, `lib/customer-portal/access.ts`, `lib/customer-portal/payments.ts`, `lib/customer-portal/webhook.ts`.
- **Core data** `CustomerPortalMember`, `CustomerPortalInvite`, `PortalInvoicePublication`, `PortalPayment`, `PortalPaymentEvent`.
- **Configuration and dependencies** Enable verified email and exact callback allowlists. Configure a dedicated Stripe test merchant and scoped secrets before accepting checkout.

1. Find or add the customer email, create an invitation and verify it.
2. Publish an issued invoice and sign in as the invited customer.
3. Open the invoice, test checkout where enabled, and reconcile payment and refunds.

**Status and verification** Implemented portal and signed Stripe fixture flow. Tests covered identity, isolation, replay and refunds. Hosted email and Stripe settlement remain open.

## 17. Mobile applications

Let warehouse staff look up exact barcodes and perform scoped warehouse tasks from the PWA and Expo client.

- **Routes** `/staff`, `/api/staff/warehouse`, `/api/native/v1/auth`, `/api/native/v1/warehouse`, `/api/native/v1/devices`.
- **Implementation** `app/staff`, `lib/staff-warehouse`, `lib/native/devices.ts`, `mobile/src`.
- **Core data** `NativeDevice`, `NativePushSubscription`, `WarehouseWorkflowOperation`, `WarehouseGrant`.
- **Configuration and dependencies** Enable intended clients, assign warehouse grants and provision signed mobile builds and push credentials for relevant platform checks.

1. Open the warehouse station or enroll the Expo device.
2. Select an authorized warehouse and look up the exact SKU or barcode.
3. Run a pick or dispatch and verify interrupted-write recovery and session revocation.

**Status and verification** Implemented PWA and native API. Local enrollment, operation replay, PWA offline shell and Hermes bundles passed. Signed builds, physical devices and live push remain open.
