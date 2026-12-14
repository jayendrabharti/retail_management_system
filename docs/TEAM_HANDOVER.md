# SEED team handover

SEED manages multi-warehouse retail stock, sales, purchasing, fulfillment, billing and customer access. The review branch combines the enhanced implementation with a maintainable Markdown library and a matching PDF/DOCX package. The application has passed isolated review. **Production release remains blocked.**

## Begin review

1. Open `feature/seed-complete-enhancements` in the existing repository and compare it with `master`. Review the source commits, the 25 migration files and the staged documentation assets.
2. Read the [overview](PROJECT_OVERVIEW.md), [feature guide](FEATURE_GUIDE.md), and [technical architecture](TECHNICAL_ARCHITECTURE.md) before changing business logic.
3. Follow the [developer setup](DEVELOPER_SETUP.md). Run the full serial suite with synthetic data and the isolated Auth and Mailpit configuration.
4. Use [QA results](QA_REPORT.md) to compare regression totals. Review the [remaining tasks](REMAINING_DEPLOYMENT_TASKS.md) and assign owners before scheduling staging.
5. Download `handover/SEED_Team_Documentation_Package.zip` from the review branch for offline team sharing. Add code review feedback in the draft pull request.

## Code and data to understand first

| Concern | Where to start | Review focus |
| --- | --- | --- |
| Tenant and warehouse isolation | `lib/business-access.ts`, `lib/warehouse-access.ts`, `lib/current-warehouse-access.ts` | Independently resolve verified identity and membership. Check exact warehouse grants before reads, writes and exports. |
| Order and inventory | `actions/order-workflow.ts`, `lib/order-allocation.ts`, `lib/warehouse-packages.ts` | The business lock coordinates reservations and stock mutations. Check recorded operation IDs and movement history before retrying. |
| Money and history | `lib/commercial-money.ts`, `actions/accounts.ts`, `actions/accounting.ts`, `lib/customer-portal/` | Verify exact cents, scoped sources and payment balance consistency. Use a reconciliation procedure for uncertain legacy manual entries. |
| Documents and reports | `actions/documents.ts`, `actions/reporting-tags.ts`, `lib/private-document-response.ts` | Preserve document snapshots and scoped report exports. |
| Integration workers | `scripts/`, `lib/integration-worker.ts`, `lib/integration-events.ts` | Preserve leased work, stable identifiers, signed events, and local fixture guards. |
| Mobile surfaces | `app/staff/`, `mobile/`, `lib/native/` | Preserve revoked-device checks and correct warehouse scope on every request. |

The migration history adds warehouse scope, order fulfillment, documents, queues, tags, customer payments and native-device state after six legacy migrations. The isolated upgrade preserves historical row fingerprints and flags legacy stock discrepancies. Review the merchant opening balances before import. There are no schema changes in the documentation handover. [Database integrity evidence](database-integrity-report.md)

## Security and known limitations

The earlier verified code scoped payment terms and journal sources, coordinated journal posts, and upgraded Nodemailer to the maintainer's patched version. Current npm audit results and isolation tests are in the QA report. Runtime verification still depends on hosted roles, Auth and Storage policies, secrets, proxy configuration and backup ownership. The existing lint warnings and PostgreSQL driver deprecation are tracked maintenance issues. [Security audit](SECURITY_AUDIT_REPORT.md)

Shopify is limited to a development-store connector pending live acceptance. WooCommerce and Amazon adapters are missing, and real EDI is pending partner certification and transport. Stripe settlement, hosted mail, Expo push and native signing need dedicated arrangements. The customer and staff app are locally testable. A successful native export confirms bundle production.

## Decisions for the team

- Select the hosting provider, required service owners and staging/production separation.
- Approve which integrations, device platforms and physical warehouse workflows are in the pilot.
- Assign finance ownership for opening balances, taxes, payment clearing and retry procedures.
- Agree on service capacity, backup targets, recovery order, alert recipients and who approves deployment.
- Use the [deployment guide](DEPLOYMENT_GUIDE.md) and [runbook](OPERATIONS_RUNBOOK.md) to gather hosted evidence before the controlled pilot.
