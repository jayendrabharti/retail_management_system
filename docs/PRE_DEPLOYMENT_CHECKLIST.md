# Pre-deployment checklist

**NOT APPROVED FOR DEPLOYMENT.** Record sign-off for the agreed rollout scope in the draft review and staging evidence.

| Priority | Status | Responsible role | Required action | Verification | Release impact |
| --- | --- | --- | --- | --- | --- |
| P0 | Open | Release owner | Complete GitHub publication and independent review of the intended commit. | Compare with `master`, verify CI, and record partner review. | Blocks merge. |
| P0 | Open | Platform owner | Select hosting and provision dedicated staging, PostgreSQL, Supabase, HTTPS, and secret storage. | Check names and roles through fresh connections, proxy behavior, login, and secret isolation. | Blocks staging acceptance. |
| P0 | Open | Database owner | Review migration checksums, privileges, data size, and backup/restore for PostgreSQL, Auth, Storage, and keyring. | Restore a representative copy. Reconcile stock, historical amounts, and provider references. | Blocks any data cutover. |
| P0 | Open | Finance lead | Reconcile opening stock, receivables, payables and historical source associations. Approve merchant clearing, tax, discounts, fees and retry controls for legacy manual finance operations. | Compare merchant books, dashboard totals, and balances across representative workflows, including manually retried payments and journals. | Blocks a merchant pilot or import. |
| P0 | Open for checkout scope | Payments owner | Verify Stripe sandbox credentials, settlement, refunds, delayed events, and retries. | Match one ledger posting and final provider status for each accepted scenario. | Blocks live customer checkout. |
| P0 | Open | Operations owner | Add process supervision, alerts, off-host retention and recovery ownership. | Rehearse failed jobs, worker restart, replica and backup loss, and restore to a new target. | Blocks pilot and production. |
| P0 | Open for provider scope | Integration owner | Install Shopify on a dedicated development store and verify live inventory, fulfillment and scopes. Obtain EDI transport, mappings, and certification where included. | Approved partner test records, retries, and provider state reconciliation. | Blocks enabling the affected integration. |
| P0 | Missing adapters | Product and integration owners | Define, implement and verify WooCommerce and Amazon mappings, fees, stock authority, refunds, and order lifecycle if included. | Merchant-approved sandbox contract and end-to-end tests. | Blocks a release that includes either connector. |
| P1 | Open | Mobile and warehouse QA | Complete signed Android/iOS installation, device revocation, barcode camera and scanner checks, parcel fit, and real push. | Exercise representative physical devices and measurements. | Blocks applicable mobile or physical workflow rollout. |
| P1 | Open | QA and platform owners | Run hosted accessibility, latency, capacity, readiness, and real email delivery checks. | Verify keyboard and assistive technology workflows, browser/network retries, mail delivery, and dashboards under intended load. | Blocks hosted acceptance for the agreed scope. |
| P2 | Open | Engineering | Remove legacy lint warnings and tighten dependencies and query concurrency before a stricter toolchain upgrade. | Clean lint and compatibility tests with the targeted dependency versions. | Maintenance follow-up. |

See the [deployment guide](DEPLOYMENT_GUIDE.md), [test results](TEST_RESULTS.md), and [known limitations](KNOWN_LIMITATIONS.md).
