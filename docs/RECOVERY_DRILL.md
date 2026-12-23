# I9 — PostgreSQL backup, restore and read-model rebuild

**Portfolio decision (2026-10-24):** the owner chose entirely free demo hosting.
[Local encrypted backup setup](PORTFOLIO_BACKUP.md) uses the owner's Windows PC,
not a paid datastore or cloud artifact quota. Full production-runtime CI passed
[run 40060645424](https://github.com/Thang4869/TriAD-Backend/actions/runs/40060645424)
in PR #227 (4,433 ms recovery, 498 ms committed-marker fixture gap). Real hosted
backup/restore and Windows scheduling were subsequently exercised by the owner;
see the dated 2026-11-20 and 2026-11-21 addenda below. No production RTO/RPO or
persistent Free Redis guarantee is claimed.

**Current status (2026-11-21):** staging database cutover to dedicated Neon
branch `triad-render-restore-20261120` is complete; the former Render PostgreSQL
is retained as rollback evidence/source, not the active app DB. Issue #143 was
closed as completed on 2026-11-20. The owner recorded a fresh encrypted backup
of the active Neon branch and a successful disposable PostgreSQL 18 restore on
2026-11-21 (see the final addendum). Multi-day unattended schedule reliability,
Free Redis persistence, PITR and guaranteed production RTO/RPO remain
unestablished; these are not claimed by the accepted free-demo scope.

**Historical baseline (2026-10-18):** The isolated PostgreSQL drill is merged and passed on `main` in [CI run #39116584480](https://github.com/Thang4869/TriAD-Backend/actions/runs/39116584480) ([restore-drill job](https://github.com/Thang4869/TriAD-Backend/actions/runs/39116584480/job/117643501456)). At that historical date, the deployed recovery evidence for Issue #143 remained open. Issue [#143](https://github.com/Thang4869/TriAD-Backend/issues/143) was later closed / completed on 2026-11-20 for the selected free-demo scope; this does not establish production RTO/RPO.

## Disposable CI drill

Job: \`PostgreSQL Backup Restore Drill (I9)\`, using PostgreSQL 16 service and \`scripts/recovery-drill.sh\`.

1. Migrate isolated \`triad_recovery_source\`, create disposable fixture with user, product/stock, one persisted order (idempotency key) and one unpublished outbox intent.
2. \`pg_dump -Fc\` source; **after dump** persist a second outbox probe on source.
3. \`pg_restore\` to empty, separate \`triad_recovery_target\`, verify restored entities and idempotency key/outbox, and confirm the post-snapshot event is **absent**.
4. Rebuild order-history and product-catalog projections using existing scripts; verify sourceVersion/amount/stock and print duration evidence in GitHub Actions job summary.

The runner uses PostgreSQL **test** credentials only. Both scripts refuse execution unless \`NODE_ENV=test\`, \`RECOVERY_DRILL_ENABLED=true\`, and the database name is an explicitly approved disposable name; the shell entrypoint also checks the exact source URL. Never reuse the script with production credentials or restore into a live database.

The recorded seconds describe a small **CI fixture**, not production RTO, RPO, full PITR capability or recoverability of Redis/BullMQ. The post-backup row being absent demonstrates a snapshot boundary, not a zero-loss backup strategy.

## Local recovery acceptance — 2026-10-19

**Status: LOCAL PASS / DEPLOYED ACCEPTANCE OPEN**

- Git revision: `3f4ad02`
- Environment: isolated Docker Desktop recovery containers
- PostgreSQL backup/restore and source-data consistency: PASS
- Snapshot boundary: PASS; post-backup outbox event absent
- Dead-letter outbox replay: PASS (isolated database)
- Redis AOF persistence across clean restart: PASS
- Order History Projection rebuild: PASS (1 order)
- Product Catalog Projection rebuild: PASS (1 product)
- Recovery HTTP `/health/live`: 200
- Recovery HTTP `/health/ready`: 200
- Recovery HTTP `/api/products`: 200; fixture `i9-restore-product` found

### Continuous local recovery timing

| Phase                                 |          Duration |
| ------------------------------------- | ----------------: |
| Create database and restore backup    |     1.166 seconds |
| Rebuild order and product projections |     0.933 seconds |
| API startup and HTTP verification     |     7.767 seconds |
| **Total local recovery**              | **9.866 seconds** |

The timer started before database creation and stopped after
successful HTTP health and product verification.

**Measurement scope:** PostgreSQL and Redis were already running.
The verified backup and Docker image were already available.
A recovery-specific HTTP entrypoint was used without starting
BullMQ workers or Outbox Relay.

This is a local recovery benchmark, **not a production RTO guarantee**.

### Outstanding acceptance requirements

- Define and verify the PostgreSQL backup schedule and retention.
- Verify off-host storage, encryption and key recovery.
- Define approved RTO/RPO targets.
- Measure actual RPO using timestamped committed/recovered writes.
- Test full background-worker recovery and relevant external integrations.
- Test authenticated API requests and safe cutover/rollback.
- Record separate staging/deployment recovery evidence.

Issue [#143](https://github.com/Thang4869/TriAD-Backend/issues/143) was subsequently closed / completed on 2026-11-20 for the selected free-demo backup/restore scope. The production-like objectives listed above (formal RTO/RPO, PITR and multi-day unattended reliability) remain unproven and were not implied by that closure.

---

## Further production objectives (not included in closed Issue #143 scope)

In a _separate_ staging environment, document backup schedule, retention, encryption/key recovery, restore operator and off-host storage. Restore to a new environment, apply/reconcile migrations, rebuild projections and replay eligible outbox items safely. Verify queue consumer restart, read-only/draining cutover and sample authenticated API requests. Measure recovery **from incident declared to service healthy** (RTO) and actual time gap between last committed write and durable recovered record (RPO) with timestamps, not benchmark inference. Record rollback procedures and explicitly approve RTO/RPO targets before calling I9 CLOSED.

### Required evidence record

| Drill date (UTC)          | Deployment SHA | Backup/snapshot reference (redacted) | RTO | RPO | Projection/outbox checks | Result and artifact link   |
| ------------------------- | -------------- | ------------------------------------ | --- | --- | ------------------------ | -------------------------- |
| Pending staging execution | —              | —                                    | —   | —   | —                        | No deployed result claimed |

Capture timestamps for incident declaration, restore completion, projection readiness and first successful authenticated health/API checks. Calculate RTO from incident declaration to service healthy. Calculate RPO from the last committed write before the incident to the latest durable write present after recovery. Keep credentials, customer data and raw secrets out of the evidence artifact.

## Full production-runtime CI drill — candidate 2026-10-24

The new `.github/workflows/recovery-runtime-acceptance.yml` runs only against
owned disposable Docker resources. No Render credentials or staging account
secrets are supplied. `scripts/acceptance/recovery-runtime.sh`:

1. Builds the actual production image; starts PostgreSQL **18** (matching the
   hosted major version), Redis 7 with AOF `appendfsync=always`/`noeviction`, and
   an internal SMTP sink that discards message content and never sends email.
2. Migrates a synthetic source database and creates a verified login fixture,
   an order/idempotency/stock fixture, an explicitly dead-lettered valid
   UserRegistered event, projections, and a waiting BullMQ email job.
3. Records PostgreSQL commit timestamps for marker 1, exports `pg_dump -Fc`,
   encrypts it using AES-256-GCM, deletes the plaintext/original key and restores
   using the separately copied ephemeral escrow key. Native tests reject
   wrong keys, tampering and overwriting output without publishing plaintext.
4. Commits marker 2 after the backup, declares the simulated incident and
   restores into a clean target. Only marker 1 must be present. The observed
   fixture RPO is the actual source commit-timestamp gap between these markers;
   `track_commit_timestamp` is enabled **only on the disposable database**.
5. SIGKILLs and restarts the disposable Redis process. The AOF marker and waiting
   BullMQ job must survive. This is a process crash, not a host/power-loss test.
6. Rebuilds both projections using compiled production functions, requeues only
   the selected dead letter through the production maintenance service, then
   starts **dist/server.js**, including its real Outbox Relay and BullMQ workers.
7. Logs in through the actual HTTP API and checks authenticated order history
   plus catalog. The restored event must publish with successful handler logs;
   two real worker jobs must complete into the internal SMTP sink.
8. Gracefully drains the target, starts the preserved source on the same local
   endpoint for an authenticated rollback rehearsal, then returns to the target.
   Source post-backup marker 2 remains intact; restarting must not repeat email
   effects or alter order/stock state.

The address/token/key/dump-free `recovery-runtime-evidence` artifact records
incident-to-authenticated-worker-ready time, marker commit timestamps/loss gap,
replay/worker/persistence/API/rollback assertions and the tested SHA. The backup,
image and source services are already available at incident declaration. No
production objective is approved or inferred from this microfixture. The CI
artifact retains **evidence only**, not a usable backup or encryption key.

### Confirmed hosting blockers — 2026-10-24

Read-only inspection of My Workspace confirms:

| Resource               | Actual configuration                                | Recovery consequence                                                                                |
| ---------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| triad-postgres-staging | Free, PostgreSQL 18, expires 2026-11-20             | No Render-managed backup/PITR; logical dump and a separate retention destination are not configured |
| triad-redis-staging    | Free Valkey 8.1.10, noeviction, persistenceMode=off | Queue/cache state is lost on restart; CI AOF guarantees do not apply to this instance               |
| triad-api-staging      | Free Docker, HTTP/worker/relay in one process       | Idle spin-down/restarts preclude a continuously running worker guarantee                            |

Current provider references: [Free limitations](https://render.com/docs/free),
[Postgres recovery](https://render.com/docs/postgresql-backups). Use PostgreSQL
**18** client tools for a dump of the hosted PostgreSQL 18 database; the old
PostgreSQL 16 CI drill is not a hosted export procedure.

**Owner decision:** free portfolio hosting accepted; see PORTFOLIO_BACKUP.md for
the best-effort local daily backup and manual retention/key custody. First real
backup/restore and schedule evidence are still pending. Production RTO/RPO and
hosted cutover are outside this demo acceptance.
No paid resource, schedule, secret, IP allowlist or live datastore was
changed by that historical candidate. The instruction to keep #143 open applied only at the time of the 2026-10-24 snapshot and was superseded by the 2026-11-20 closure record.


## Owner-operated backup, cutover and restore update — 2026-11-20

This update supersedes only the earlier statements that the first real backup
and Windows scheduling were still pending. It preserves the historical CI and
local-drill measurements above; those measurements are not hosted RTO/RPO.

- The owner reported successful Render and Neon backup runs at **03:00 and
  03:20 ICT on 2026-11-20**.
- A selected encrypted Render archive was restored into a disposable
  PostgreSQL 18 container and its schema was checked successfully. The owner
  reported a PASS result. This is a local archive verification, not a restore
  into a replacement hosted database.
- The owner previously verified an independent offline copy of the recovery
  key and Render archive by hash and successfully restored the copied Render
  archive. The Neon archive copy was hash-verified, but a separate restore of
  that copy using the offline key was not evidenced in that earlier test.
- Backup coverage from 14–19 November was uneven because the Windows PC was
  not running during every scheduled window. The configured three-hour cadence
  must not be represented as eight successful backups on every date.
- The **09:20 ICT** Neon attempt remains pending owner confirmation. Record it
  only after checking the actual archive and its PASS receipt.
- The old Render Free PostgreSQL resource had an expiry warning for
  **2026-11-20 13:24:50 UTC (20:24:50 ICT)**. Its final provider state is not
  asserted here; verify the provider before relying on it. The staging app's
  database cutover to Neon is complete, with the Render DB retained as rollback
  evidence/source.

As of this 2026-11-20 snapshot, Issue #143 was still open pending a fresh encrypted backup restore and further schedule evidence. This statement is superseded by the 2026-11-21 closure record below: the selected free-demo acceptance was completed, while multi-day unattended reliability and production RTO/RPO remain unproven. Historical backup streak gaps remain; do not claim a seven-
day streak. The completed staging cutover is distinct from full recovery
acceptance. Do not claim guaranteed RTO/RPO or durable Free Redis/worker state. No hosted resource or schedule was
changed by this documentation update.


## Post-cutover Neon restore and issue closure — 2026-11-21

The owner recorded the final free-demo recovery evidence in the closing comment
on [Issue #143](https://github.com/Thang4869/TriAD-Backend/issues/143):

- Active source: Neon staging database `triad_staging` on branch
  `triad-render-restore-20261120`.
- `BackupNeon` ran through Task Scheduler at 00:20 ICT on 2026-11-21;
  `LastTaskResult = 0`.
- Encrypted archive `triad-portfolio-20261120T172009556Z-18b9b429.dump.enc`
  (77,555 bytes) had a matching verification receipt.
- The archive passed integrity verification and disposable PostgreSQL 18
  restore, including required-schema checks and cleanup.
- The preceding 21:20 attempt failed at restore with `pg_attver`; the later
  attempt passed after the metadata compatibility filter was applied.

Issue #143 was marked **closed / completed** on 2026-11-20. The accepted scope
covers the selected free-demo backup/replacement/restore workflow and CI
recovery evidence. It does not establish PITR, persistent deployed Free Redis,
formal production RTO/RPO, or guaranteed multi-day unattended schedule
reliability. The old Render PostgreSQL remains retained as rollback evidence;
no retirement is implied by issue closure.
