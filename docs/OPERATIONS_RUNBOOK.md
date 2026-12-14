# SEED operations and maintenance

This guide applies to an approved isolated or hosted environment. Confirm the environment, active Git SHA and responsible operator before intervening. [Deployment guide](DEPLOYMENT_GUIDE.md)

## Start, monitor and restart

| Process | Supported start | Routine observation |
| --- | --- | --- |
| Web, hosted | `npm run start:deployment` | Confirm guarded database identity and health checks before admitting traffic. |
| Web, local | `npm run dev:workspace` | Verify the isolated database and Auth settings before running development fixtures. |
| Webhooks | `npm run worker:webhooks` | Inspect destination, signing credentials and attempts. |
| Channels | `npm run worker:channels` | Compare mapping and publication status against provider state. |
| Automation | `npm run worker:automations` | Inspect due occurrences, timezone, lease age and authorized action results. |
| EDI | `npm run worker:edi` | The current fixture transport is limited to isolated tests. A real provider needs certification. |
| Native push | `npm run worker:native-push` | Verify project credentials, delivery receipts and revoked device handling. |

Probe `GET /api/health/live` and `GET /api/health/ready`. Inspect pool usage, connection errors, missing migrations or read grants when readiness fails. Use supervised restarts and alert on web errors, worker exits, oldest due jobs, retries, stale leases and backup age. Auth, provider delivery and payment acceptance need separate end-to-end probes. Store redacted correlation IDs and errors. Exclude customer content, access tokens, signing secrets and provider payload details from shared logs.

## Handle failed and uncertain work

1. Identify business, warehouse, operation ID, event ID and attempt history.
2. Confirm whether the service actually committed the operation before submitting a retry. Inspect persisted queue state and reconcile the provider record.
3. Resume the relevant worker under supervision. Use the supported replay operation with the original stable ID. Check reconciliation after the lease is recovered.
4. For an interrupted legacy manual payment or journal, compare the document balance, transaction history and source reference before another entry. Use approved finance corrections for duplicates.
5. On a payment incident, pause new checkout creation. Preserve signed callbacks and provider references for reconciliation. For an outbound integration incident, pause the affected subscription or worker and preserve queue history.

## Reconcile inventory and money

Use Inventory, Orders and Packing for movements, allocations and shipment state. Confirm on-hand counts against movements and reservations against open order lines by warehouse. Use the isolated-only `npm run warehouse:audit` for local backfill flags. Check a supplier dispatch separately, because its payable is not a warehouse stock movement. Compare issued invoices, sales and purchase balances, payment records, clearing accounts and provider events. Record any discrepancy with the affected source IDs and approved remediation. Preserve historical stock and money records.

## Back up and restore

1. Record the release SHA, timestamp, migration count and intended recovery point. Back up PostgreSQL via the platform snapshot or `pg_dump`, plus Supabase Auth, Storage, and the credential keyring under approved access rules. Retain an off-host copy.
2. Restore to a fresh isolated target. Verify private access and reasonable account role grants as well as schema, inventory, ledger and provider ID fingerprints. Run `node scripts/readiness-migrations.cjs --backup` only against the guarded local database to reproduce the PostgreSQL rehearsal.
3. For a bad release, pause affected writes, compare application and schema compatibility, and choose the compatible prior artifact or a reviewed forward fix. A code rollback leaves database migrations applied. When restoration is required, reconcile operations after the backup before rerouting traffic.
4. Before reopening, verify web and workers independently, compare external state, then re-enable enabled processes individually and monitor the backlog.

## Rotate secrets and update releases

Record ownership and expiration for database credentials, provider credentials, the connection keyring and receiver signing keys. Verify new credentials while retaining access to required previous vault keys. Test encrypted binding and recovery before retiring anything. For new versions repeat lockfile audits, schema checks, tests, backup rehearsal and staged acceptance. Document newly discovered risks and assign an owner before releasing. [Deployment tasks](REMAINING_DEPLOYMENT_TASKS.md) · [Environment reference](ENVIRONMENT_REFERENCE.md)
