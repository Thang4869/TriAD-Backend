# Observability operations

**Status:** partial implementation; request/log/trace correlation is implemented in this change. Hosted dashboards, alert delivery and measured SLOs are not yet accepted.

**Service:** `triad-api-staging`  
**Trace backend:** Grafana Cloud Tempo / OTLP (see [OTLP staging acceptance](OTEL_STAGING_ACCEPTANCE.md))  
**Primary operations runbook:** [OPERATIONS.md](OPERATIONS.md)

## Current evidence and limits

- Hosted OTLP trace ingestion and trace visibility were verified on 2026-11-25. That proves trace ingestion, not alert coverage or a service-level objective.
- The application already registers Prometheus metrics for HTTP traffic, checkout, outbox, projections, queues, token-store failures and rate limiting.
- The `/metrics` route is mounted only outside production in `src/app.ts`. Production deliberately does not expose it publicly.
- The current Render Blueprint configures the OTLP trace exporter only. No hosted Prometheus scrape, remote-write or OTLP metrics pipeline is declared in this repository.
- Therefore, Prometheus metric names in the source are not evidence that those metrics are queryable in Grafana Cloud. Do not provision metric alerts against an unverified datasource or expose `/metrics` publicly to make a dashboard work.

## Request-to-trace correlation

Each HTTP request receives a server-generated UUID in `X-Request-Id`. Caller-supplied `X-Request-Id` values are intentionally ignored so clients cannot choose log correlation identifiers.

The request logger records:
- `requestId`: stable per-request identifier returned in the response header;
- `traceId` and `spanId`: included only when a valid active OpenTelemetry span exists;
- method, URL, response status and duration.

Use the `traceId` to find the corresponding trace in Grafana Explore, and the `requestId` to locate the matching structured application log lines in Render. Do not log authorization headers, cookies, access/refresh tokens, passwords or OTLP credentials.

## Service-level indicators

Measure these from a verified production/staging telemetry source before declaring an SLO:

| SLI | Definition | Scope |
|---|---|---|
| Availability | successful HTTP requests / eligible HTTP requests; exclude expected 4xx client errors, include 5xx and unexpected server failures | API |
| Latency | p95 and p99 request duration, segmented only by bounded route templates and method | API |
| Checkout reliability | successful checkout operations / all completed checkout attempts | Checkout |
| Outbox freshness | age of the oldest active unpublished event, plus dead-letter count | Outbox |
| Rate-limit dependency health | Redis-backed rate-limit store failures and fail-closed 503 decisions | Security / Redis |

Do not use raw URL paths, user IDs, email addresses, IPs, tokens, order IDs or arbitrary client values as metric labels. Keep dimensions bounded to route templates, HTTP method, status class, queue name and fixed operation categories.

## Initial SLO proposal — not yet an accepted commitment

A 99.5% rolling 30-day API availability objective is a candidate for a low-cost demo service, not a measured or approved production SLO. Before adoption:
1. collect at least seven consecutive days of representative traffic;
2. validate request instrumentation and denominator semantics;
3. agree maintenance/health-check exclusions;
4. record the baseline and error budget owner.

Use multi-window burn-rate alerting only after the SLI is queryable. For a 99.5% objective, candidate fast-burn windows are 5m/1h at 14.4x and 30m/6h at 6x. Tune for actual traffic volume; suppress paging when the sample count is too small. A dashboard panel or alert rule with no connected datasource is not operational evidence.

## Alert-to-runbook map

| Signal | Severity | First response |
|---|---|---|
| API availability fast burn | page / urgent | Check [health and first response](OPERATIONS.md#first-response), then correlate 5xx logs with trace IDs. |
| API p95 latency regression | warning | Compare route-template latency, database/cache spans and deployment timestamp. |
| Outbox lag or dead-letter growth | urgent | Follow the Outbox/worker recovery guidance in [OPERATIONS.md](OPERATIONS.md); never delete outbox rows manually. |
| Redis rate-limit store failures | urgent | Follow [rate-limit staging drill](RATE_LIMIT_STAGING_DRILL.md); preserve fail-closed behavior. |
| Trace export failures | warning | Check Render service environment and Grafana receiver health without printing endpoint credentials or headers. |

Alert routing, contact ownership, notification delivery and resolved-notification behavior remain unverified until configured and tested in the Grafana Cloud workspace.

## Remaining acceptance work

- [ ] Select and verify a secure hosted metrics ingestion path. Do not expose production `/metrics` publicly.
- [ ] Confirm the Grafana Cloud metrics datasource UID and that each required metric is present with expected labels.
- [ ] Provision a service dashboard using only verified datasource UIDs and tested queries.
- [ ] Provision actionable alerts with severity, owner, runbook URL, no-data behavior and notification policy.
- [ ] Test alert firing and recovery using a controlled non-production signal.
- [ ] Measure the baseline and approve the SLO/error-budget policy.
- [ ] Inspect trace attributes and confirm graceful-shutdown exporter flush behavior.

## Safe verification

The request correlation regression tests are:
`tests/unit/shared/middlewares/request-context.middleware.test.ts` and
`tests/unit/shared/middlewares/logger.middleware.test.ts`.

Run the repository CI gates for typecheck, lint, unit/integration, architecture, build, mutation and runtime smoke. A passing CI run verifies code behavior in its test environment; it does not configure Grafana Cloud or prove alert delivery.
