# SEED architecture

```mermaid
flowchart LR
  Web[Staff web and PWA] --> Next[Next.js App Router]
  Phone[Expo warehouse client] --> API[Native and staff HTTP APIs]
  Customer[Customer portal] --> Next
  Next --> Auth[Supabase Auth and Storage]
  API --> Auth
  Next --> Domain[Server actions and domain modules]
  API --> Domain
  Domain --> Prisma[Prisma and PostgreSQL]
  Domain --> Queue[Transactional event and job records]
  Queue --> Prisma
  Workers[Supervised integration workers] --> Prisma
  Workers --> Providers[Enabled providers]
  Providers --> API
```

| Boundary | Implementation |
| --- | --- |
| Web UI | `app/(main)` contains Dashboard, Inventory, Billing, Analytics, and Settings. Client forms call typed server actions. `app/staff` is the warehouse PWA and `app/portal` handles customer access. |
| Auth and tenant selection | `proxy.ts` refreshes eligible staff sessions. `supabase/server.ts` supplies verified identity. Domain authorization resolves active membership and warehouse grants before scoped operations. The business cookie selects scope and access is independently resolved on the server. |
| API surface | Route handlers in `app/api` include health, Stripe callbacks, the staff station, and the native auth, warehouse, and device APIs. Private document and export routes authorize before serving data. |
| Domain operations | `actions/` and `lib/` implement catalog, fulfillment, accounting, documents, reporting, and integration behavior. Stable operation identifiers and database locks serialize retryable stock and financial writes. |
| Persistence | `prisma/schema.prisma` defines business-owned records. Migration history adds warehouse scope, workflow and document versions, outbox jobs, and portal and device state. `prisma/connection.cjs` connects through the PostgreSQL adapter. |
| Integrations | Connection secrets are encrypted with a versioned server keyring. Workers resolve business and provider bindings when claiming durable jobs, record outcome and retry information, and recover stalled leases. EDI and some other connectors use fixtures for isolated acceptance. |
| Native | `mobile/src` calls the versioned native API. The app stores the enrolled device token using secure storage. Current role and warehouse grants are checked on requests. |

## Transaction boundaries

Stock-changing workflows serialize on the relevant business and write inventory, movements, and operation state together. Warehouse orders reserve available stock before shipping. A supplier dispatch records a separate fulfillment result. Finance writes use scoped document balances and posted entries. Manual journals use the same business lock and require scoped source records. The current warehouse and portal payment paths also use replay identifiers. Invoice issuance stores an immutable document snapshot. Worker calls happen through durable jobs so network failure can be retried independently of stock and ledger commits.

## Deployment boundary

The web process and workers use separately provisioned roles. Their guarded entry points verify the database name, login role, and deployment marker. Hosting supplies HTTPS, configuration and secrets, monitoring, and recovery. Local fixture services are gated to their expected workspace configuration. [Deployment guide](DEPLOYMENT_GUIDE.md) · [Database evidence](database-integrity-report.md)
