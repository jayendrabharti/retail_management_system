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

Use the [documentation index](docs/README.md) or download the [team PDF and DOCX package](handover/SEED_Team_Documentation_Package.zip).

| Read | For |
| --- | --- |
| [Project overview](docs/PROJECT_OVERVIEW.md) and [project status](docs/PROJECT_STATUS.md) | Business roles, workflows and current scope |
| [Technical architecture](docs/TECHNICAL_ARCHITECTURE.md) and [feature guide](docs/FEATURE_GUIDE.md) | System, data and usage across all 17 feature areas |
| [Developer setup](docs/DEVELOPER_SETUP.md) and [QA report](docs/QA_REPORT.md) | Reproducing the isolated checks |
| [Deployment guide](docs/DEPLOYMENT_GUIDE.md) and [environment reference](docs/ENVIRONMENT_REFERENCE.md) | Hosting, service configuration and secret injection |
| [Remaining deployment tasks](docs/REMAINING_DEPLOYMENT_TASKS.md) and [operations runbook](docs/OPERATIONS_RUNBOOK.md) | Owners, approvals, operations and recovery |
| [Team handover](docs/TEAM_HANDOVER.md) and [GitHub review handover](docs/GITHUB_REVIEW_HANDOVER.md) | Partner review, setup and feedback |
| [Security audit](docs/SECURITY_AUDIT_REPORT.md) and [known limitations](docs/KNOWN_LIMITATIONS.md) | Findings and external release gates |
