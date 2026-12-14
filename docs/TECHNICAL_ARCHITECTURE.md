# SEED technical architecture

## System boundaries

```mermaid
flowchart TB
  Browser["Staff and owner browser"] --> App["Next.js App Router"]
  Customer["Customer browser"] --> Portal["Portal routes"]
  PWA["Staff PWA"] --> Station["Staff warehouse API"]
  Expo["Expo secure device session"] --> Native["Native API v1"]
  App --> Actions["Server actions"]
  Portal --> Domain["Business and warehouse services"]
  Actions --> Domain
  Station --> Domain
  Native --> Domain
  App --> Auth["Supabase Auth"]
  Portal --> Auth
  Native --> Auth
  Browser --> Storage["Supabase image Storage"]
  Domain --> PG["Prisma and PostgreSQL"]
  PG --> Worker["Integration workers"]
  Worker --> Provider["Provider endpoints"]
```

The App Router keeps page components and route handlers together. Components render customer-facing pages in `app/portal/`, warehouse screens in `app/(main)/inventory/`, billing in `app/(main)/bills/` and operator configuration in `app/(main)/settings/`. Client controls call server actions or typed HTTP endpoints. `app/api/staff/warehouse/route.ts` serves the staff station. Native authentication, warehouse requests and devices use `/api/native/v1/auth`, `/api/native/v1/warehouse` and `/api/native/v1/devices`. `/api/portal/stripe` receives signed Stripe events. Liveness and readiness are under `/api/health/`.

## Authentication and authorization

```mermaid
flowchart TB
  Start["Staff sign-in or customer link"] --> Auth["Supabase verifies identity"]
  Auth --> Session["Server identity lookup"]
  Session --> Staff["Active business membership"]
  Staff --> Grant["Warehouse grant or owner role"]
  Grant --> Write["Scoped staff action"]
  Session --> Customer["Active portal membership"]
  Customer --> Publication["Explicit invoice publication"]
  Publication --> Read["Scoped customer read or checkout"]
  OTP["Native OTP"] --> Enroll["Enroll or rotate device"]
  Enroll --> Token["Bearer token and active device"]
  Token --> Grant
```

The business selector cookie supplies a requested scope. `lib/business-access.ts`, `lib/current-warehouse-access.ts` and `lib/warehouse-access.ts` resolve verified identity, active membership and warehouse permissions on the server. The portal additionally checks the customer membership and publication. Native enrollments store a token hash server-side and revoke or rotate device sessions. The native client keeps bearer credentials in secure storage. `proxy.ts` refreshes applicable staff sessions. Private reports and documents use scoped handlers and no-store responses. Supabase Storage policies apply to images separately from Prisma authorization.

## Selected data relationships

```mermaid
erDiagram
  BUSINESS ||--o{ BUSINESS_USER : includes
  BUSINESS ||--o{ WAREHOUSE : owns
  BUSINESS_USER ||--o{ WAREHOUSE_GRANT : receives
  WAREHOUSE ||--o{ WAREHOUSE_GRANT : scopes
  PRODUCT ||--o{ INVENTORY : identifies
  WAREHOUSE ||--o{ INVENTORY : holds
  WAREHOUSE ||--o{ STOCK_MOVEMENT : records
  WAREHOUSE ||--o{ FULFILLMENT_ORDER : processes
  FULFILLMENT_ORDER ||--o{ FULFILLMENT_ORDER_LINE : contains
  FULFILLMENT_ORDER ||--o{ WAREHOUSE_PACKAGE : packs
  WAREHOUSE_PACKAGE ||--o{ WAREHOUSE_PACKAGE_ITEM : contains
  WAREHOUSE_PACKAGE ||--o| WAREHOUSE_SHIPMENT : dispatches
  BUSINESS ||--o{ SALE : records
  SALE ||--o{ SALE_ITEM : includes
  BUSINESS ||--o{ PURCHASE : records
  PURCHASE ||--o{ DROPSHIP_PURCHASE_LINE : supplies
  SALE ||--o{ PORTAL_PAYMENT : reconciles
```

The diagram uses singular conceptual names for the corresponding Prisma models. In `prisma/schema.prisma`, business-owned entities use identifiers and tenant-scoped relations. `Inventory` tracks on-hand quantity, available quantity, overall reservations and the portion reserved to orders. Warehouse selection and product scopes are checked before applying movements. The original six migrations precede 19 enhancement migrations. The warehouse backfill keeps historical IDs and records discrepancies for reconciliation.

## Inventory and order lifecycle

```mermaid
flowchart TB
  PO["Create replenishment order"] --> Receipt["Post stock receipt"]
  Sale["Create commercial order"] --> Allocate["Reserve local stock"]
  Receipt --> Allocate
  Allocate --> Shortage["Backorder shortage"]
  Shortage --> Receipt
  Allocate --> Pack["Pack allocated units"]
  Pack --> Ship["Dispatch and decrement stock"]
  Ship --> Invoice["Issue document snapshot"]
  Sale --> Supplier["Supplier dispatch and payable"]
  Supplier --> Invoice
  Invoice --> Payment["Post payment and reconcile"]
```

A business-level PostgreSQL transaction lock coordinates stock-changing writes. Backorder allocation uses FIFO with an audited override path. Pack operations work on allocated units. Dispatch adjusts physical and reserved balances together and writes a movement. Supplier dispatch updates supplier fulfillment and payables separately. Warehouse workflow writes carry operation IDs so a retry can reuse the committed result.

Sales and purchases keep document totals, paid amounts and balances. Amounts and rounding use decimal handling in the enhanced finance paths. Ledger entries and document balances update in the same transaction. Current warehouse and portal payment paths have replay protection. Legacy manual journals and partial payment retries need operational controls for uncertain submissions. Invoice issuance stores a versioned snapshot separate from live templates.

## Integration architecture

```mermaid
flowchart TB
  Tx["Retail transaction"] --> Event["IntegrationEvent"]
  Event --> Queue["Durable queue and job attempts"]
  Queue --> Worker["Lease and provider handler"]
  Worker --> External["Enabled external service"]
  External --> Callback["Signed callback or imported response"]
  Callback --> Validate["Verify scope, binding and identity"]
  Validate --> Tx
  Worker --> History["Attempt outcome and retry"]
  History --> Queue
```

The workers in `scripts/` coordinate PostgreSQL jobs, bounded retries and resumable leases. `lib/integration-worker.ts`, `lib/integration-events.ts` and feature-specific handlers implement the processing. Webhooks use signed events, destination validation and scoped credentials. The connection keyring encrypts stored credentials and needs retention across rotation. Shopify contract tests cover a development-store adapter. EDI uses a fixture transport. Stripe settlement and native push require provider-stage acceptance. [Deployment guide](DEPLOYMENT_GUIDE.md) · [Environment reference](ENVIRONMENT_REFERENCE.md)
