# TriAD Backend Architecture

## Context

```mermaid
flowchart LR
  FE[Frontend] --> API[TriAD HTTP API]
  API --> DB[(PostgreSQL write model)]
  API --> Redis[(Redis)]
  API --> Queue[BullMQ]
  DB --> Outbox[Transactional outbox]
  Outbox --> Relay[Outbox relay]
  Relay --> Projections[(CQRS read models)]
  Relay --> External[Email and image providers]
```

## Containers

```mermaid
flowchart TB
  subgraph App[Modular monolith]
    Presentation[Express routes and controllers]
    Application[Use cases and ports]
    Domain[Aggregates and value objects]
    Adapters[Prisma, Redis, BullMQ and provider adapters]
    Relay[Outbox relay and projection handlers]
  end
  Presentation --> Application
  Application --> Domain
  Application --> Adapters
  Adapters --> DB[(PostgreSQL)]
  Relay --> DB
  Relay --> Application
```

**Arrow semantics:** Arrows in this container diagram show runtime collaboration and interaction flow; they do not define compile-time dependency direction. In particular, `Application --> Adapters` does not mean that application code depends on concrete adapters. The Composition Root selects and wires adapter implementations to application ports, as specified in [ADR-005](#adr-005-hexagonal-boundaries).

## Components

```mermaid
flowchart LR
  Catalog[Catalog query] --> CatalogRead[Product catalog projection]
  Orders[Order history query] --> OrderRead[Order history projection]
  Dashboard[Admin dashboard query] --> DashboardRead[Dashboard read adapter]
  Events[Domain events] --> Handler[Projection handler]
  Handler --> CatalogRead
  Handler --> OrderRead
  Handler --> DashboardRead
```

## Decisions

### ADR-001: Modular monolith

Bounded contexts remain modules in one deployable process. This preserves local transactions and keeps operational cost low while ports, events and outbox records leave a future service boundary explicit.

### ADR-002: Transactional outbox

Aggregate changes and event records commit in one database transaction. The relay uses leases and handler execution logs, so delivery is at-least-once while each registered handler is idempotent per event.

### ADR-003: CQRS projections

Catalog, order history and dashboard have dedicated projection tables. Query adapters read those tables; write repositories remain responsible for commands. The dashboard adapter composes `admin_dashboard_projection` for summary totals, `order_history_projection` for order analytics, and `product_catalog_projection` for catalog analytics. `newUsers30Days` remains a narrow query-side count over `users` because no user read model exists yet. Projections are eventually consistent, which is preferred over coupling frontend reads to aggregate joins.

### ADR-004: Saga orchestration

Saga state machines and persistence adapters exist for future payment and cancellation orchestration, but **production checkout currently uses a PostgreSQL ReadCommitted transaction with explicit row-level locks, conditional stock/version updates and transactional outbox**. The Saga is not invoked by the current production checkout request. Per-step timeout/retry and compensation are design/implementation components that require production adapter wiring and end-to-end failure tests before they can be claimed as an active production path.

### ADR-005: Hexagonal boundaries

Domain code depends only on domain types and application ports. Prisma, Redis, queues and external providers are adapters selected by the composition root.

## Trade-offs

- Read models add migration and replay responsibility and are eventually consistent.
- Outbox and Saga reliability require operational monitoring for lag, dead letters and stuck state.
- A modular monolith gives simpler transactions but does not provide independent scaling per bounded context.

## Checkout sequence

The current production checkout path is transaction-based. `CheckoutSaga` is a prepared orchestration state machine and is not wired into the production request path until payment and Saga port adapters are available.

```mermaid
sequenceDiagram
  participant API as Checkout API
  participant Service as CheckoutService
  participant DB as PostgreSQL
  participant Stock as StockReservationService
  participant Outbox as Transactional outbox
  participant Relay as OutboxRelay

  API->>Service: checkout(userId, input)
  Service->>DB: begin ReadCommitted transaction
  Service->>Stock: lock stock rows and conditionally reserve
  Service->>DB: create order and items
  Service->>Outbox: persist domain events
  Service->>DB: clear cart
  Service->>DB: commit
  Outbox-->>Relay: committed events available
```

## Projection update sequence

```mermaid
sequenceDiagram
  participant Aggregate as Aggregate
  participant DB as PostgreSQL
  participant Relay as OutboxRelay
  participant Handler as ProjectionHandler
  participant Read as Read model
  Aggregate->>DB: commit state and outbox event
  Relay->>DB: claim event with lease
  Relay->>Handler: publish event
  Handler->>Read: idempotent upsert
  Handler-->>Relay: handler log success
  Read-->>API: eventually consistent query
```

### ADR-006: Metrics are domain signals

Checkout, reservation, compensation and projection lag are emitted at the application boundary rather than inferred from logs. This makes SLOs queryable and keeps alert rules independent of log formatting.

### ADR-007: Compatibility-first value objects

Value objects enforce normalization and invariants inside aggregates while exposing primitive getters at the existing mapper boundary. This hardens the domain without changing frontend DTOs.

### ADR-008: Runtime process topology

TriAD currently runs the HTTP server, BullMQ workers, and OutboxRelay in the same application process.

This is an intentional deployment decision for the current workload and portfolio scope rather than an architectural limitation. Queue processing and outbox delivery already have explicit lifecycle management and graceful shutdown integration.

Separate worker entrypoints or runtime-role flags should only be introduced when operational evidence requires independent scaling, rolling deployment, resource isolation, or failure isolation between HTTP traffic and background processing.

Until that requirement exists, keeping a single process avoids unnecessary deployment complexity while preserving clear component boundaries in the codebase.

## Operations

```bash
npm install
docker compose up -d postgres redis
npm run prisma:migrate:deploy
npm run seed
npm run dev
```

Validation gates:

```bash
npm run typecheck
npm run lint
npm run test
npm run test:integration
npm run test:contract
npm run test:chaos
```

Production uses `docker-compose.prod.yml`. Monitor `/health`, `/health/ready`, `/metrics`, outbox lag, dead-lettered events and Saga states. The frontend should use the documented Swagger contract at `/api/docs`; CORS origins are configured through `CORS_ORIGIN` in production.
