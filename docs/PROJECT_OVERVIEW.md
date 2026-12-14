# SEED Retail Management System

SEED brings stock, fulfillment, billing and customer access together for small multi-warehouse retailers. A business owner can follow an order from purchase and receiving through packing, invoicing, payment and reconciliation. Warehouse operators work within assigned locations. Customers can open invoices and shipment information published to their own account.

## Who uses SEED

| User | Work they do | Access boundary |
| --- | --- | --- |
| Business owner | Create the business, configure warehouse access, manage the catalog, publish documents and reconcile accounts | Verified identity and active business ownership or membership. Administration is checked on the server. |
| Warehouse staff | Receive, view, pick, pack, dispatch or transfer stock | Separate warehouse grants for viewing, receiving, packing and transfer. |
| Integration operator | Manage connections, channels, webhook rules, scheduled automation and partner exchanges | Business-scoped credential and configuration access. |
| Customer | Confirm access, see published invoices and shipments, and pay where checkout is enabled | A verified portal identity linked to the customer record and the published invoice. |
| Native warehouse staff | Use the barcode workflow or handle shipping from Expo | An enrolled device session and current warehouse grants. |

## Architecture at a glance

```mermaid
flowchart LR
  Staff["Staff web and PWA"] --> App["Next.js application"]
  Portal["Customer portal"] --> App
  Expo["Expo warehouse app"] --> App
  App --> Data["Prisma and PostgreSQL"]
  App --> Auth["Supabase Auth and Storage"]
  Data --> Workers["Integration workers"]
  Workers --> Providers["Configured providers"]
```

Next.js 16, React 19 and TypeScript implement the routes and user interfaces. Prisma 7 connects the application to PostgreSQL. Supabase supplies identity and public catalog/profile image storage under configured policies. PostgreSQL stores business records and durable integration jobs. The warehouse PWA uses the same application, while the separate Expo client calls versioned APIs. [Technical architecture](TECHNICAL_ARCHITECTURE.md)

## Business flow

1. Create a business and warehouse. Onboarding creates a default warehouse and opening accounts.
2. Create a category, stock product and supplier. Assign view, receive, pack and transfer permissions as needed.
3. Create and receive a replenishment purchase order. A receipt records physical stock and can allocate to existing backorders.
4. Create a sale with warehouse lines, supplier-fulfilled lines, or both. Warehouse lines reserve local stock. Supplier lines create separate supplier work and payables.
5. Pack allocated units, issue packing slips, and dispatch shipments. Generate an invoice from an approved document version and publish it to the customer.
6. Record payment and reconcile reserved stock, movements, invoices, receipts and dashboard totals. Stable operation IDs guard the enhanced warehouse and payment paths against duplicate retries.

## Where the code lives

| Directory | What to look for |
| --- | --- |
| `app/` | App Router pages, route handlers, the staff PWA and the customer portal. Route groups such as `(main)` organize files without adding URL segments. |
| `actions/`, `lib/` | Typed server actions, authorization helpers, inventory and finance rules, provider contracts and queue handlers. |
| `prisma/` | Schema and versioned migrations for business data, inventory, documents, integrations and accounts. |
| `supabase/` | Auth and Storage clients, isolated service settings and local image-bucket policies. |
| `scripts/`, `tests/` | Startup guards, migration rehearsal, workers and fixture-backed regression suites. |
| `mobile/`, `public/` | Expo client plus shared web assets, staff manifest resources and the offline service worker. |
| `docs/`, `handover/` | Markdown source, shareable exports and the packaged handover. |

## Development and release status

The enhanced application supports 17 planned areas to varying degrees. Most core workflows have isolated end-to-end data coverage. Shopify uses a development-store connector, and EDI and parts of delivery use fixtures. WooCommerce and Amazon adapters are missing. Signed mobile builds, physical packing and scanning, managed recovery, and live-provider acceptance remain release gates. [Project status](PROJECT_STATUS.md) · [Feature guide](FEATURE_GUIDE.md) · [Remaining deployment tasks](REMAINING_DEPLOYMENT_TASKS.md)
