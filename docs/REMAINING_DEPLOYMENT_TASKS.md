# Remaining deployment tasks

**NOT APPROVED FOR DEPLOYMENT.** Record accepted evidence in the draft PR and pilot review. P0 blocks the confirmed scope. P1 must be completed or explicitly accepted by the responsible owner. P2 can be deferred. The status reflects current evidence. Local tests do not substitute for hosted operations or provider acceptance. [QA report](QA_REPORT.md) · [Deployment guide](DEPLOYMENT_GUIDE.md)

## Release tasks

| Task ID | Task | Priority | Status | Why required | Exact action | Verification criteria | Responsible role |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R01 | Publish and review | P0 | IN PROGRESS | Independent acceptance | Verify the reviewed branch and SHA, draft PR and expanded GitHub Actions suite. | CI passes and review comments are resolved. | Release owner |
| R02 | Choose hosting and scope | P0 | NOT STARTED | Defines runtime and dependencies | Approve platform, business scope, traffic targets and enabled features. | Substantive hosting and launch scope recorded. | Product and platform |
| R03 | Provision and separate environments | P0 | NOT STARTED | Isolates test from real data | Create staging and production PostgreSQL and Supabase projects, DNS and TLS. | Environment identities and permissions are independently verified. | Platform owner |
| R04 | Inject runtime configuration | P0 | UNVERIFIED | Prevents wrong-target and secret exposure | Set the environment marker, role/name selectors, TLS URLs and public build variables. Disable fixture flags. | Preflight and guarded startup accept only the intended roles. | Platform and security |
| R05 | Approve database upgrade | P0 | UNVERIFIED | Protects real history | Review migration checksums and locks on a representative isolated copy. Check task and maintenance windows. | Upgrade, index timings and drift checks agree with migration plan. | Database owner |
| R06 | Restore all service state | P0 | UNVERIFIED | Enables recoverable rollout | Back up and restore PostgreSQL, Auth, Storage and the vault keyring to an isolated target. | Restore meets recovery targets and matches representative row and access checks. | Database and operations |
| R07 | Reconcile merchant inventory and finance | P0 | UNVERIFIED | Prevents discrepancies at opening | Compare opening stock and movements, payment terms, receivables, payables, clearing accounts, taxes and discounts. | Finance signs off on mapped balances and sampled workflow totals. | Finance lead |
| R08 | Guard manual finance retries | P0 | UNVERIFIED | Avoids duplicate postings on uncertain legacy retries | Agree a ledger recheck procedure for interrupted legacy writes or deploy stable request identities for the included paths. | Interrupted test leaves one intended payment or journal posting. | Engineering and finance |
| R09 | Configure hosted Auth and Storage | P0 | UNVERIFIED | Protects cross-tenant and customer access | Allow-list callbacks, configure SMS and email, verify scopes and image policies. | Owner, staff and portal sessions pass confirmation, revocation and isolation. | Identity and QA |
| R10 | Supervise web and workers | P0 | NOT STARTED | Makes outages and stuck work observable | Set alerts on readiness, retry failures, queue age, leases, backup age and restart budgets. | Inject a staging failure and verify alert routing, restart and replay. | Operations |
| R11 | Review release security | P0 | UNVERIFIED | Confirms effective protections at the edge | Recheck runtime advisories, grants, headers and log redaction on release versions. | No unresolved critical issue in the approved scope. | Security |
| R12 | Accept Stripe settlement | P0 | BLOCKED | Protects checkout and ledger | Provision Stripe sandbox, register endpoint and run settlement, refund, duplicate and delayed callback tests. | Provider and SEED totals match with one posting per accepted event. | Payments owner |
| R13 | Accept Shopify contract live | P0 | BLOCKED | Protects channel stock and order history | Bind a development store and exercise authorized inventory, fulfillment and replay writes. | Shopify and SEED records agree under approved scopes. | Integration owner |
| R14 | Build missing connectors if in scope | P0 | BLOCKED | WooCommerce and Amazon have no adapters | Approve order, stock, fee and refund contracts and provision separate provider test accounts. | Implemented connector passes contract and live sandbox reconciliation. | Product and integration |
| R15 | Implement and certify partner EDI if in scope | P0 | BLOCKED | Local fixture transport is insufficient | Approve standards, mappings, transport and credentials with the trading partner. | Partner signs off on acknowledgments, failures and recovery. | Integration owner |
| R16 | Accept mail and webhook recipients | P1 | BLOCKED | Proves actual delivery and limits | Set approved Auth SMTP and any required operational delivery. Exercise signed webhook traffic and recovery. | Verify delivery and alert behavior without local fixtures. | Integration and operations |
| R17 | Measure hosted performance | P1 | UNVERIFIED | Checks capacity and responsiveness | Load representative stock, orders and queue events in staging. Profile owner lists, reporting and workers. | Agreed latency, error and resource thresholds pass. | Platform and performance QA |
| R18 | Accept browser and physical warehouse flows | P1 | UNVERIFIED | Validates workflows under store conditions | Walk through supported browsers and assistive tech. Test printer margins, actual cartons, scanner and network interruption. | Staff approve the workflow and scope/access tests pass. | Warehouse QA |
| R19 | Accept native installation and push | P1 | BLOCKED | Bundle output alone cannot confirm hardware | Provision signing, Expo/FCM/APNs and physical test devices for applicable platforms. | Install, enroll, scan, receive push, revoke and verify recovery. | Mobile QA |
| R20 | Run pilot and record approval | P0 | NOT STARTED | Proves integrated real use | Agree pilot participants, constraints, rollback triggers and acceptance owners. | Pilot reconciles and named owners sign production decision. | Release and merchant |
| R21 | Improve legacy lint and concurrency tooling | P2 | NOT STARTED | Reduces maintenance cost | Address existing lint and pg concurrency deprecation warnings with targeted tests. | Lint baseline shrinks and driver upgrade rehearsal passes. | Engineering |

## External accounts and launch impact

| Service | Access and configuration needed | Acceptance and impact |
| --- | --- | --- |
| Hosting, PostgreSQL and Supabase | Platform admin, database owner, dedicated projects, runtime and migration logins, secrets, backups, domain and TLS. | Verify environment isolation and full recovery. Blocks hosted staging and production. |
| SMS and SMTP | Dedicated Auth credentials and verified sender/domain. Operational application email may need additional implementation. | Verify OTP, recovery and delivery. Blocks rollout when the flow depends on it. |
| Stripe | Test merchant, test API key and signing secret for the registered endpoint. | Verify payouts or settlement records as applicable, refunds, delayed events and the ledger. Blocks checkout. |
| Shopify | Authorized app, development store, approved scopes and keyring. | Validate stock and fulfillment writes. Blocks Shopify activation. |
| WooCommerce and Amazon | Authorized test stores or SP-API access plus separately implemented mappings and adapters. | Blocks each unimplemented connector if included. |
| EDI partner | Partner-approved maps, message standards, secure transport and certification access. | Round-trip approved messages and audit failures. Blocks real EDI. |
| Webhook receiver and Expo | Approved HTTPS endpoint and signing key. For push, dedicated Expo project, platform credentials and signed builds. | Confirm delivery, retry and revocation. Blocks the affected capability. |

## Release checklist and decision

- [ ] Partner approved the reviewed source and hosted CI.
- [ ] Staging identity, HTTPS, tenant grants and recovery verified.
- [ ] Merchant opening stock and balances reconciled with a legacy retry procedure.
- [ ] Every enabled provider and physical workflow accepted in the release scope.
- [ ] Monitoring, recovery targets and incident roles tested.
- [ ] Controlled pilot signed off and production decision recorded.

| Stage | Verdict | Evidence or gate |
| --- | --- | --- |
| Partner review | GO | Reviewed source, actual test logs and handover available. Independent review remains a workflow step. |
| Staging | UNVERIFIED | The isolated artifact and database rehearsal passed. Hosted roles, provider configuration and recovery remain unverified. |
| Controlled pilot | NO-GO | Depends on hosted staging, finance reconciliation and acceptance of the enabled services and hardware. |
| Full production | NO-GO | No completed controlled pilot or hosted operational sign-off. |

**Final recommendation — NO-GO for production.**
