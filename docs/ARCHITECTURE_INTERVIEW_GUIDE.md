# Backend architecture and interview guide

This guide explains engineering decisions that can be demonstrated in the repository. Describe implementation and limitations separately; use linked tests and operational records to support each claim.

## 1. System shape: modular monolith

TriAD is a TypeScript/Express modular monolith. Bounded contexts such as Auth, Products, Cart, Checkout, Orders, Reviews and Admin are deployed as one application. Application ports keep persistence and provider details behind adapters.

**Why this shape**
- A single deployable process keeps local transactions and operations straightforward for the current project scale.
- Module and port boundaries preserve separation of concerns without the operational cost of microservices.
- A service split should follow measured scaling or isolation needs, not a desire to add infrastructure.

**Evidence:** [Architecture](ARCHITECTURE.md), [composition root](../src/container.ts), [DI tokens](../src/core/di/tokens.ts), [application entrypoint](../src/app.ts).

**Interview prompt — Why not microservices?** The checkout invariant spans stock, discounts, order creation, cart cleanup and event persistence in one PostgreSQL transaction. A modular monolith provides a simpler consistency boundary. Ports and domain events retain seams for later extraction if operational evidence justifies it.

## 2. Dependency direction and OOP boundaries

The HTTP layer validates and translates requests. Application services coordinate use cases through ports. Domain entities and value objects own business invariants. Infrastructure adapters implement persistence, queues and external integrations. The composition root selects concrete adapters and wires dependencies.

Runtime collaboration arrows do not define compile-time dependency direction: application code should depend on abstractions, while the composition root supplies concrete adapters.

**Evidence:** [DI tokens](../src/core/di/tokens.ts), [container wiring](../src/container.ts), [auth repository port](../src/modules/auth/application/ports/auth.repository.port.ts), [Prisma auth repository](../src/modules/auth/infrastructure/repositories/prisma-auth.repository.ts), [ADR-005](ARCHITECTURE.md#adr-005-hexagonal-boundaries).

**Interview prompt — Where is Dependency Inversion applied?** Application-facing interfaces define required capabilities; Prisma/Redis/BullMQ implementations are injected by the composition root. Use cases can be tested without coupling them to a database or provider.

## 3. Checkout consistency and idempotency

The current COD checkout is transaction-based, not a production-wired payment Saga. `CheckoutUnitOfWork` runs a PostgreSQL ReadCommitted transaction. The write path locks relevant stock rows, performs conditional stock/version updates, handles discount usage, creates the order and items, clears the cart, and persists outbox events before commit.

A user-scoped idempotency key and database uniqueness protect retries after a lost HTTP response: a retry should resolve to the existing committed order rather than reserve stock or create a second order.

**Evidence:** [checkout service](../src/modules/checkout/checkout.service.ts), [unit of work](../src/modules/checkout/infrastructure/prisma-checkout-unit-of-work.ts), [stock reservation](../src/modules/checkout/services/stock-reservation.service.ts), [consistency integration tests](../tests/integration/checkout.recovery-consistency.test.ts), [ADR-0001](adr/0001-transactional-checkout-outbox.md).

**Interview prompts**
- Why ReadCommitted plus explicit locks instead of Serializable? Explain the selected lock/conditional-write strategy and bounded retry boundary; do not claim that it eliminates all conflicts.
- What happens if the client times out after commit? The client retries with the same idempotency key and the existing order is resolved; response loss does not undo the database commit.

## 4. Transactional Outbox and asynchronous work

A business mutation and its durable event intent are committed together in PostgreSQL. The relay claims pending events with leases, publishes them to registered handlers, tracks per-handler execution, retries failures and dead-letters exhausted work. This is at-least-once processing; consumers must be idempotent.

The Outbox closes the database-commit-to-enqueue crash window. It does not make SMTP atomic with BullMQ completion and does not guarantee exactly-once email delivery.

**Evidence:** [Outbox relay](../src/core/outbox/outbox-relay.ts), [event schema](../src/core/outbox/outbox-event-schema.ts), [event wiring](../src/shared/domain/event-bus/wire-domain-events.ts), [event durability policy](EVENT_DURABILITY.md), [registration process-crash test](../tests/integration/auth.registration-process-crash.test.ts), [outbox recovery integration test](../tests/integration/auth.registration-outbox-recovery.test.ts).

**Interview prompt — What if a handler succeeds but the process crashes before success is recorded?** The event may be delivered again. Handler tracking and idempotent side effects make replay safe; external email delivery remains at-least-once and may produce duplicates.

## 5. CQRS projections and consistency

Write repositories remain authoritative for commands. Dedicated projections serve catalog, order history and dashboard queries where read isolation is useful. Projection handlers use source versions to prevent stale events from overwriting newer state. Read models are eventually consistent and require rebuild/replay procedures.

**Evidence:** [projection handler](../src/core/outbox/projection-handler.ts), [projection ordering tests](../tests/integration/projection.ordering.test.ts), [operations and rebuild procedures](OPERATIONS.md), [ADR-003](ARCHITECTURE.md#adr-003-cqrs-projections).

**Interview prompt — Why can an order appear in detail before it appears in the order list?** The committed write is authoritative and the detail path has a write-side fallback when the projection row is absent. The list reads the asynchronously updated projection, so it is eventually consistent.

## 6. Authentication, authorization and token lifecycle

Authentication includes password verification, email verification, refresh-token rotation/revocation, TOTP challenges, OAuth identity resolution, account availability checks, CSRF protection for cookie-authenticated writes, and rate limiting. Explain the specific flow being discussed and distinguish access-token expiry from explicit revocation.

Security-sensitive changes should preserve generic responses where account existence must not be disclosed, validate state at the server boundary, and avoid logging credentials, cookies, raw tokens or verification links.

**Evidence:** [auth service](../src/modules/auth/auth.service.ts), [auth repository port](../src/modules/auth/application/ports/auth.repository.port.ts), [token service](../src/modules/auth/services/token.service.ts), [threat model](THREAT_MODEL.md), [security policy](../SECURITY.md), [auth unit tests](../tests/unit/modules/auth).

**Known follow-up:** Manual verification-email resend is currently a direct/best-effort enqueue path. Durable resend through the Outbox and invalidation of superseded links are tracked separately in [Issue #361](https://github.com/Thang4869/TriAD-Backend/issues/361) and [Issue #362](https://github.com/Thang4869/TriAD-Backend/issues/362). Do not describe those follow-ups as completed.

## 7. Testing strategy and quality gates

Use the narrowest test that proves behavior, then run broader repository gates. Unit tests validate isolated invariants and use-case branches. Integration tests exercise PostgreSQL/Redis adapters and transactional behavior. Contract tests validate the published API schema. Full-stack CI exercises cross-repository flows. Architecture, lint, typecheck, build, mutation and runtime-smoke gates provide different evidence; one passing build is not equivalent to all CI checks passing.

Typical local commands (with required isolated services and environment configured):

```bash
npm ci
npx prisma generate
npm run typecheck
npm run lint
npm run architecture:check
npm run test:unit
npm run test:integration
npm run test:contract
npm run build
```

**Evidence:** [package scripts](../package.json), [CI workflow](../.github/workflows/ci.yml), [portfolio evidence and known limits](PORTFOLIO_EVIDENCE.md), [learning guide](LEARNING_GUIDE.md).

Never point integration tests, recovery scripts or chaos drills at production data. Follow each script's explicit safety guards.

## 8. Observability and operations

The application emits structured request logs, request IDs, trace correlation, Prometheus metrics and OpenTelemetry traces. These implementation capabilities are not proof that every hosted datasource, dashboard, alert route or SLO has been accepted.

For an incident, correlate response `X-Request-Id` with application logs and the trace ID with the tracing backend. Use bounded metric labels; never use user IDs, emails, tokens, order IDs or arbitrary URL paths as labels.

**Evidence:** [observability runbook](OBSERVABILITY_OPERATIONS.md), [operations runbook](OPERATIONS.md), [request context middleware](../src/shared/middlewares/request-context.middleware.ts), [metrics registry](../src/core/metrics/metrics.registry.ts).

**Current limitation:** hosted metrics ingestion, datasource verification, dashboard provisioning and alert behavior must be evidenced in Grafana. Hosted trace ingestion alone does not prove metrics or alert coverage. See [Issue #363](https://github.com/Thang4869/TriAD-Backend/issues/363).

## 9. Deployment, recovery and honest scope

Use release and recovery runbooks for deployment, health checks, database recovery and projection rebuilds. Keep CI fixture measurements separate from local or hosted measurements. A successful `/health/ready` response proves readiness at that point; it does not by itself prove that the user journey is live or correct.

**Evidence:** [release procedure](RELEASING.md), [recovery drill](RECOVERY_DRILL.md), [staging portfolio evidence](PORTFOLIO_EVIDENCE.md), [health routes](../src/core/health).

**Do not claim**
- Exactly-once SMTP delivery.
- A production-wired payment/refund Saga or live payment gateway.
- A measured production SLO, RTO or RPO without approved targets and representative measurements.
- A complete hosted login-to-checkout journey until its staging acceptance evidence is attached.
- Grafana metric/alert coverage based only on source code or OTLP traces.

## 10. A practical interview walkthrough

A concise walkthrough can follow one COD checkout request:

1. Start at the route/controller and identify validated input and authenticated user.
2. Follow the application service into the unit of work.
3. Explain the PostgreSQL transaction, stock/discount invariants and idempotency key.
4. Show where the order, cart mutation and outbox intent commit together.
5. Follow the relay lease and handler tracker.
6. Explain why the read projection can lag and how source-version ordering protects it.
7. Open the corresponding integration tests and identify which dependencies are real and which are controlled.
8. Finish with the operational runbook and state what has and has not been verified on staging.

For every answer, use: **decision → alternative considered → invariant or trade-off → source/test evidence → remaining limitation**. If evidence is missing, say so rather than turning an intended design into a production claim.
