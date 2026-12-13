# Known limitations and release blockers

**NOT APPROVED FOR DEPLOYMENT.** Review the [prioritized checklist](PRE_DEPLOYMENT_CHECKLIST.md) for owners, acceptance evidence, and impact by rollout scope.

| Release blocker | Next acceptance step |
| --- | --- |
| Hosted staging configuration and recovery | Use a dedicated staging database and Supabase project. Bootstrap and verify runtime and worker roles. Exercise proxy/cache behavior, Auth confirmations, and full PostgreSQL, Auth, Storage and keyring restore. |
| Payment and live channel verification | Complete signed Stripe sandbox settlement, refund, delayed webhook and replay checks. Install the Shopify app on a dedicated development store and verify permissions, inventory writes, fulfillment and rate limits. |
| WooCommerce and Amazon, if included in the release | Both adapters are missing. Choose order status, fulfillment, tax, fee, refund and stock ownership rules. Provision a dedicated WooCommerce store with REST API credentials or an approved Amazon SP-API application with seller authorization and regional roles. Shopify currently supports configured development stores. [WooCommerce orders](https://developer.woocommerce.com/docs/apis/rest-api/v3/orders/) · [Amazon Orders API](https://developer-docs.amazon/sp-api/lang-en_EN/docs/orders-api) · [Shopify setup](shopify.md) |
| EDI and email delivery | EDI transports and acknowledgments use the isolated versioned fixture format. Real message standards, partner mappings, release controls, and secure transports require partner specifications. Mailpit delivery cannot substitute for real notification email. |
| Mobile devices and distribution | Android and iOS bundles are tested locally. Development builds, signing, physical installation, camera/barcode scanning, Expo/FCM/APNs behavior, and store requirements remain separate gates. |
| Hosting operations | Provision HTTPS, secret management, a worker supervisor, operational monitoring, off-host backups, and capacity testing against the actual hosting plan. The local benchmark measures one query pattern rather than hosted capacity. |

Additional scope depends on the rollout. The catalog adds categories and stock products with an explicit owner workflow. Bulk catalog management, generic carrier label purchasing, merchant dispute automation, and the reference product’s wider reporting dimensions are outside the locally verified scope. The 3D planner needs physical fit and load checks for representative stock.

For merchants importing legacy records, reconcile opening receivables, payables, and inventory before cutover. The legacy payment actions preserve the existing cash-account posting convention. Merchant-specific bank and card clearing, legacy accrual reconciliation, and request identifiers for retries of partial legacy payments still need an agreed policy. The current commercial workflow uses operation IDs for manual payments, and the portal uses signed provider event identities.

The mobile warehouse APIs page inventory, order, and shipment lists. Several owner screens still fetch their full scoped inventory or order list. The dashboard rollup rehearsal confirms the expected totals for one synthetic query. Load-test the owner screens and worker throughput with the size of the intended pilot.

The supported web stack still has tooling cleanup. Next's ESLint preset adapts older plugins to run on ESLint 10, while three plugins still declare npm peer ranges ending at ESLint 9. The clean install and lint command complete. Lint reports 85 warnings for existing explicit `any` uses and synchronous updates in effects. The regression run also reports a PostgreSQL driver warning about concurrent queries on one transactional client. Address these when the affected areas are next changed and before relying on stricter toolchain gates or a future pg major version.
