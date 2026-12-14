# SEED operations runbook

Use the procedures below after a release owner approves staging. Identify the environment and the last deployed commit before taking action. [Deployment guide](DEPLOYMENT_GUIDE.md)

## Monitor

- Probe `GET /api/health/live` for a responsive process and `GET /api/health/ready` for bounded database reads. An ongoing mismatch means the web process is running and its database is unavailable or lacks expected tables or permissions. Check migration status, role grants, and database pool health before admitting traffic.
- Monitor request latency and error rate, web and worker restarts, active database connections, the age and count of due jobs, stalled leases, repeated failures, backup age, and restore verification. Create alerts with an assigned responder and a way to identify the affected environment. Log identifiers and redacted error codes. Keep customer records, provider responses, and secrets out of logging targets.
- Use separate end-to-end staging probes for Auth verification, stock or dispatch, mail, payment, and scoped private downloads. Health routes verify process and database availability.

## Workers and schedules

| Process | Start | Operations |
| --- | --- | --- |
| Webhooks | `npm run worker:webhooks` | Check signing keys, endpoint connectivity, attempts, and delivery history before replay. |
| Channels | `npm run worker:channels` | Confirm the active store binding and compare channels, stock publication, and shipment state. |
| Automation | `npm run worker:automations` | Keep the process supervised. It enqueues due scheduled rules internally. Check next occurrence, queue delay, and dedupe before replay. |
| EDI | `npm run worker:edi` | The local command uses the fixture mailbox. Partner transport and certification are required for hosted use. |
| Native push | `npm run worker:native-push` | Verify project and device state, delivery, and receipt polling with an approved Expo project and signed builds. |

For a failed job, inspect its business, operation ID and status. Check whether the external provider applied the change before retrying. Restart a stopped worker under supervision and inspect expired leases. Use the supported retry path with the original operation ID. Confirm stock and ledger state before reopening affected operations. [Integration and worker configuration](DEPLOYMENT_GUIDE.md#worker-and-provider-setup)

When a legacy manual payment or journal reports an interrupted submission, compare the document balance, transaction history, and source reference before making another entry. The legacy manual entry paths can record a second payment or journal if the first one committed. Record duplicate corrections using the approved finance procedure. [Known limitations](KNOWN_LIMITATIONS.md)

## Backups, restore, and cutover

1. Back up PostgreSQL with the approved provider snapshot or `pg_dump`, and export or snapshot Supabase Auth, Storage, and the credential keyring using the approved platform procedure. Record the timestamp, environment, expected migration count, row counts and checksums. Secure access and retain an off-host copy.
2. Restore into a newly provisioned isolated database and dedicated Auth and Storage projects. Use staging credentials from the approved secret store. Verify restore with migration history, counts and hashes, representative inventory, balances, document access, and integration binding checks. The isolated rehearsal command is `node scripts/readiness-migrations.cjs --backup`.
3. Before an approved cutover, pause traffic that writes stock, customer checkout, and outbound workers. Reconcile outstanding provider operations and take a final backup. Run migrations only against the explicitly identified migration connection, verify readiness, and resume individual workers and traffic after reconciliation.
4. For a failed migration or bad release, keep writes paused, preserve event and provider history, and inspect migration status. Roll back the application using a known compatible artifact. Restore into a separate target when recovery requires a database restore. Reconcile operations recorded after the backup before routing traffic. [Recovery rehearsal evidence](database-integrity-report.md)
