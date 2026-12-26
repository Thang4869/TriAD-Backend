# Staging Outbox / Redis / BullMQ recovery acceptance

**Status: harness added; staging acceptance remains pending.** This harness is an
operator-run, run-scoped probe. It does not replace the full Issue #359 drill or
the separate SMTP verification in Issue #360.

## Safety prerequisites

Run only after inspecting the Render staging API and Redis resources and obtaining
the exact dedicated staging PostgreSQL host/database and Redis host from the
authorized staging configuration. Do not copy production endpoints or secrets.

Required environment variables:

- `STAGING_RECOVERY_ENABLED=true`
- `STAGING_RECOVERY_TARGET=triad-api-staging`
- `STAGING_RECOVERY_REDIS_RESOURCE=triad-redis-staging`
- `STAGING_RECOVERY_CONFIRMATION=I_APPROVE_DISPOSABLE_TRIAD_STAGING_FIXTURES`
- `STAGING_RECOVERY_DATABASE_HOST` and `STAGING_RECOVERY_DATABASE_NAME`: exact
  inspected staging PostgreSQL hostname and database name (the database name
  must contain `staging`)
- `STAGING_RECOVERY_REDIS_HOST`: exact inspected staging Redis hostname
- `DATABASE_URL` and `REDIS_URL`: credentials for those same staging resources
- `STAGING_RECOVERY_COMMIT_SHA`: SHA being verified

The script rejects local PostgreSQL, a mismatched hostname, a mismatched target
service/resource, and missing explicit confirmation. Never weaken these checks.

## Execution

From a checked-out branch with dependencies installed and the TypeScript build
available:

```sh
npm run build
node scripts/acceptance/staging-outbox-recovery.cjs
node --test tests/scripts/staging-outbox-recovery.test.cjs
```

The runtime probe creates two UUID-scoped synthetic outbox events. One starts
pending; the other starts dead-lettered and is requeued through the production
`OutboxMaintenanceService`. A run-scoped relay store restricts claims and updates
to those two event IDs, preventing the probe from claiming unrelated staging
outbox rows. The production `OutboxRelay`, `PrismaOutboxHandlerTracker`, and
`EventBus` publish the events to a dedicated BullMQ queue. A real BullMQ Worker
fails its first attempt and then succeeds; stable job IDs, handler SUCCESS logs,
published rows, and absence of duplicate jobs are asserted.

The script removes only its own outbox rows (handler logs cascade), run-scoped
queue jobs, and run-scoped Redis attempt keys in a `finally` block. It does not
create users, products, orders, or send email. If the process is forcibly killed,
automatic cleanup cannot run; inspect and remove only rows/jobs with the printed
run ID after confirming they belong to this fixture.

## Evidence limits

A PASS proves the isolated event → production relay/tracker → real Redis/BullMQ
queue/worker path, BullMQ retry, stable job identity, and dead-letter maintenance
replay for the synthetic probe. It does **not** prove production email delivery,
SMTP retry/dead-letter behavior, an OS-level relay SIGKILL, or pending-job
persistence across a Redis restart. The earlier staging Redis suspend/resume
proved Redis reconnection and readiness recovery only; Redis persistence is OFF,
so it does not prove volatile queue preservation. Keep Issue #359 open until the
remaining outage/restart and idempotency evidence is collected and reviewed.
