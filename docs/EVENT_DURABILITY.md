# Event durability policy — TriAD Backend

**Reviewed:** 2026-10-15  
**Scope:** Auth and Reviews; production event relay + downstream projections.  
**Status:** Initial registration verification and manual resend intents use the transactional Outbox. Resend implementation is under review in #361; CI and staging evidence are pending. A1/T6 recovery integration tests, including real SIGKILL relay recovery and dead-letter replay, have CI evidence through merged PR #169. Staging Redis/BullMQ/SMTP delivery evidence remains outstanding; no exactly-once delivery claim.

## Classification matrix

| Signal / side effect                                                   | Producer & consumer                                                                                             | Reliability / idempotency decision                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UserRegistered` → dashboard projection                                | Password registration and new OAuth identity; `DashboardProjectionHandler:UserRegistered`                       | **Durable**: the new user, cart and outbox event commit in one PostgreSQL transaction. Outbox relay retries after process restart. `(outboxEventId, handlerName)` tracked by `PrismaOutboxHandlerTracker`; dashboard recomputation is idempotent.                                                   |
| `ReviewCreated` / `ReviewDeleted` → product rating projection          | `PrismaReviewsRepository`; `ProductCatalogRatingProjectionHandler:<eventName>`                                  | **Durable (already implemented)**: review mutation and outbox commit together. Handler recomputes rating and has per-event/per-handler completion tracking. If outbox write fails, transaction rolls back.                                                                                          |
| `UserEmailVerified`                                                    | `User.verify()` emits internally; no subscribed handler in `wire-domain-events.ts`                              | **Local only**: no downstream side effect currently. Not persisted or published. If a consumer is introduced, reassess durability together with the user update transaction.                                                                                                                        |
| `UserPasswordChanged`, `UserTwoFactorEnabled`, `UserTwoFactorDisabled` | Domain event types exist; no subscribed handler                                                                 | **Not currently dispatched** from AuthService. No outbox required for an unconsumed event; introducing security notifications/audit consumers requires a separate reliable delivery design.                                                                                                         |
| Initial account verification email                                     | `UserRegistered` transactional outbox → `RegistrationVerificationHandler` → PostgreSQL token digest + BullMQ `EmailService` | **Durable enqueue intent (CI PASS, live recovery outstanding)**: user/cart/event commit together; dispatcher retries after PostgreSQL/queue failure. Only a SHA-256 digest is stored in PostgreSQL; the event-derived HMAC token and stable BullMQ job ID support replay. PostgreSQL atomically replaces older token digests and consumes the current unexpired digest while marking the account verified. Provider delivery is at-least-once and can still fail; BullMQ retries are finite. |
| Verification email resend                                              | `AuthService.resendVerificationEmail` → PostgreSQL token update + `VerificationEmailResendRequested` outbox event → `VerificationResendHandler` → BullMQ | **Durable intent (CI pending)**: token digest and event commit in one transaction. The handler derives the token from a unique event request ID, atomically confirms that the token is still current, and refreshes its 15-minute expiry when attempting delivery. This prevents a prolonged queue outage from consuming the link lifetime before it is sent. Enqueue uses a stable idempotency key; superseded resend events are skipped and queue failures are retried by Outbox Relay. Only the digest is stored in PostgreSQL; raw tokens are not included in event payloads. |

## Failure handling and crash windows

- Outbox persistence failure: fail the transaction; no user/cart/review mutation is committed. No success response should be reported.
- PostgreSQL commit succeeds, relay crashes before processing: pending row remains in the outbox and is retried by relay with leases, backoff and dead-letter rules.
- Handler fails after its side effect but before tracking success: duplicate invocation is possible. Consumers must remain idempotent; dashboard refresh and rating recalculation overwrite computed state.
- New OAuth account: existing linked identity or repeated callback returns `created: false`; it does **not** add another `UserRegistered` outbox row. Unique provider/subject in DB guards concurrent creates.
- Initial verification email PostgreSQL/BullMQ enqueue fails: `UserRegistered` outbox row stays unpublished or retries until success/dead-letter, while registration can return success after the PostgreSQL commit. The user can use `resendVerificationEmail` if processing is delayed.
- Replay uses the same HMAC-SHA256 verification token derived from `(userId, UserRegistered.occurredAt)` and a stable BullMQ job ID. Secrets/tokens are not stored in outbox payload. An existing verified user is skipped.
- Sending SMTP mail is **not** atomic with BullMQ completion. Repeated emails can still occur after a job timeout/crash or after the BullMQ dedupe retention window. Dead-letter alerting/manual replay must be operationalized; no exactly-once email claim.
- Manual `resendVerificationEmail` creates a unique resend event and derives its HMAC token from the event identity. The token digest and outbox event commit atomically. Queue failures are retried by Outbox Relay; each delivery attempt refreshes the current token's 15-minute expiry. An event is skipped if a newer resend, verification, suspension or deletion has made it obsolete.
- `UserEmailVerified` has no subscriber, therefore intentionally not put into outbox. If audit/security consumers are implemented, address durability before subscribing.

## Newly added recovery verification (14/10/2026)

- `AuthService.verifyEmail()` now consumes the current unexpired token digest and marks `isVerified=true` in one conditional PostgreSQL transaction. Replayed, expired, superseded, suspended, deleted, and already-verified accounts cannot obtain a session from an old link.

During rollout, verification links issued before this migration that exist only in Redis will no longer be accepted. Users must request a fresh verification email; legacy Redis keys expire naturally.
- `tests/integration/auth.registration-outbox-recovery.test.ts` uses real PostgreSQL outbox records, lease writes, `OutboxRelay` and `PrismaOutboxHandlerTracker`. It tests abandoned leases, authoritative PostgreSQL token issuance and a BullMQ enqueue outage with persisted retry/backoff and deterministic job identity.
- The integration tests isolate claim selection to their own outbox IDs to avoid consuming unrelated fixtures. They do **not** simulate a real OS-level process kill or live Redis/BullMQ/SMTP connections. This remains an explicit staging release gate.

## A1/T6 post-PR #167 crash and dead-letter evidence

GitHub Actions for merged [PR #169](https://github.com/Thang4869/TriAD-Backend/pull/169)
passed its **Unit & Integration Tests** including the new tests:

- `tests/integration/auth.registration-process-crash.test.ts` starts an actual
  child Node.js process with `OutboxRelay`, waits until the persisted
  `UserRegistered` lease enters the handler, sends OS-level `SIGKILL`,
  confirms the record is not marked published, expires only the lease **in the
  test DB** and lets a new relay finish with one SUCCESS handler log.
  It uses the same Prisma schema as its parent Vitest worker.
- `tests/integration/auth.registration-outbox-recovery.test.ts` verifies that
  exhausting attempt #10 dead-letters registration verification; an operator
  can replay the dead letter with `OutboxMaintenanceService`, after which
  the handler can complete and record SUCCESS.

**Scope:** PostgreSQL and the relay/tracker are real; verification-token authority is PostgreSQL-backed. BullMQ enqueue and SMTP are replaced by controlled test doubles. The kill is
real; the 30-second lease wait is accelerated by updating its expiry. This is
not an end-to-end proof of external email delivery.

### Remaining staging release drill

Run with a dedicated staging database, real Redis/BullMQ, and a safe/test SMTP
transport. Register a disposable account; record outbox event ID and the
verification job ID. Kill the relay **before** its handler completes, restart,
and check that lease expiry permits replay. Disconnect Redis, reconnect, then
confirm retry/backoff and that only the intended BullMQ job exists. Exercise
SMTP retries until dead-letter handling, confirm operator replay works, and
measure link usability relative to the 15-minute token TTL and total queue
delay. Capture timelines, duplicate-delivery observations and recovery logs;
do not label this test complete using mocks alone.

## Reproducible evidence / release gate

1. `npm run typecheck`, `npm run lint`, `npm run architecture:check`.
2. `npm run test:unit -- tests/unit/modules/auth/auth.service.test.ts tests/unit/modules/auth/registration-verification.handler.test.ts tests/unit/modules/auth/verification-resend.handler.test.ts tests/unit/core/di/domain-event-wiring.test.ts tests/unit/jobs/email.job.test.ts`.
3. `npm run test:integration -- tests/integration/auth.repository.test.ts tests/integration/auth.verification-resend-outbox-recovery.test.ts tests/integration/reviews.repository.test.ts` (Postgres/Redis/Testcontainers available).
4. Verify rollback injection for password and OAuth registrations, single event on repeated OAuth callback, existing Reviews transactional tests.
5. Integration: `tests/integration/auth.repository.test.ts` replays committed `UserRegistered` event after simulated queue error with a stable token/job ID. CI PASS still required.
6. Run an actual outbox relay restart/kill-process and SMTP/Redis outage scenario before claiming crash recovery or an email delivery SLO.

**Next:** perform a staging drill with actual Redis/BullMQ/SMTP failure and queue replay, measure link TTL relative to queue delay, and attach reproducible operator evidence. CI already covers a real process kill with PostgreSQL; A1/T6 remains PARTIAL until the external dependencies are validated.
