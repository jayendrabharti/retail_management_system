# SEED Retail Management System

SEED manages stock, purchasing, fulfillment, billing, and customer access for multiple retail businesses. Staff work in the web app, warehouse PWA, or Expo client. Customers use a separate portal to view published invoices, shipments, and payments.

**Release status: NOT APPROVED FOR DEPLOYMENT.** The isolated review passed 80 tests, the production build, and a legacy migration and restore rehearsal. Hosted staging and provider acceptance remain open. [Test results](docs/TEST_RESULTS.md) · [Pre-deployment checklist](docs/PRE_DEPLOYMENT_CHECKLIST.md)

## What you can do

- Restrict inventory access by business and warehouse. Receive purchases, allocate backorders, transfer stock, fulfill dropship and warehouse orders, and track packages through delivery.
- Issue invoices and packing slips from versioned templates. Apply reporting tags and finance formulas, and reconcile payments and balances.
- Configure connections, webhook delivery, approved web tabs, channel imports, and automation. Shopify has a development-store connector. EDI uses the local fixture transport. WooCommerce and Amazon adapters remain open.
- Share authorized invoices and shipment details with customers. Warehouse staff can use keyboard or camera entry through the PWA or Expo app. External, hosted, and physical-device verification has its own release gates. [Feature guide](docs/FEATURE_GUIDE.md)

## Architecture

Next.js 16, React 19, and TypeScript serve the web UI and HTTP APIs. Server actions enforce permissions and write through Prisma 7 to PostgreSQL 17. Supabase supplies Auth and Storage. PostgreSQL jobs coordinate integrations with separate worker processes. The Expo project is in `mobile/`. [Architecture](docs/ARCHITECTURE.md)

## Start locally

Use Node.js 22.19 or later in the Node 22 series, npm, PostgreSQL 17, and Docker for the isolated Supabase and Mailpit services. Follow the setup guide to provision the services and populate the ignored `.env` from the examples. Run these commands from the repository root once the local URLs and keys are configured. [Developer setup](docs/DEVELOPER_SETUP.md)

```powershell
npm.cmd ci
npx.cmd --no-install prisma generate
npm.cmd run db:verify
npm.cmd run db:migrate
npm.cmd run fixture:auth
npm.cmd run dev:workspace
```

Open http://127.0.0.1:3000/login. Use synthetic records and the local test accounts described in the setup guide.

## Documentation

| Read | For |
| --- | --- |
| [Project overview](docs/PROJECT_OVERVIEW.md) | How the business workflows fit together |
| [Architecture](docs/ARCHITECTURE.md) and [feature guide](docs/FEATURE_GUIDE.md) | Modules, ownership, and all 17 feature areas |
| [Developer setup](docs/DEVELOPER_SETUP.md) and [test results](docs/TEST_RESULTS.md) | Reproducing the isolated checks |
| [Deployment guide](docs/DEPLOYMENT_GUIDE.md) and [operations runbook](docs/OPERATIONS_RUNBOOK.md) | Future staging, worker configuration, backup, and recovery |
| [Security audit](docs/SECURITY_AUDIT_REPORT.md) and [known limitations](docs/KNOWN_LIMITATIONS.md) | Findings and external release gates |
| [Pre-deployment checklist](docs/PRE_DEPLOYMENT_CHECKLIST.md) and [GitHub review handover](docs/GITHUB_REVIEW_HANDOVER.md) | Partner review and approval steps |
