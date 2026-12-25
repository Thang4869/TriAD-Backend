# Observability operations

**Status (reviewed 2026-12-26):** request/log/trace correlation and the protected production `/metrics` route are implemented. Hosted OTLP trace visibility was accepted under closed Issue #141. Grafana staging scrape health, HTTP request/latency ingestion, dashboard creation, alert routing configuration, contact-point test email, P95 alert health and Metrics Missing alert health were verified on 2026-12-26. Remaining acceptance is tracked in [Issue #363](https://github.com/Thang4869/TriAD-Backend/issues/363). No measured or owner-approved SLO is claimed.

**Service:** `triad-api-staging`  
**Trace backend:** Grafana Cloud Tempo / OTLP (see [OTLP staging acceptance](OTEL_STAGING_ACCEPTANCE.md))  
**Primary operations runbook:** [OPERATIONS.md](OPERATIONS.md)

## Current evidence and limits

## Grafana staging verification snapshot — 2026-12-26

**Environment:** Render service `triad-api-staging`  
**Application commit:** `9285a484c9424375397e3d68649042c2d8a0f166`  
**Prometheus datasource name shown in Grafana Explore:** `grafanacloud-earnestmirror3376-prom`  
**Scrape selector:** `scrape_job="triad-backend-staging"`

Verified in Grafana Cloud by querying the staging metrics datasource:

- `up{scrape_job="triad-backend-staging"}` returned `1`.
- `triad_backend_http_requests_total` is queryable with bounded HTTP dimensions including `route`, `method`, `status_code`, `scrape_job` and `job`.
- `triad_backend_http_request_duration_seconds_bucket` is queryable with HTTP labels and histogram buckets.
- Dashboard `TriAD Backend — Metrics & SLO Monitoring` was created with HTTP request-rate, HTTP 4xx/5xx-rate and P50/P95/P99 latency panels. The 4xx/5xx panel displayed zero after its query was corrected.
- Existing `TriAD - High HTTP P95 Latency` reports Health OK and uses contact point `triad-staging-alerts`.
- Existing `TriAD - Backend Metrics Missing` was corrected to detect both a down target and a missing target:
  ```promql
  max(1 - up{scrape_job="triad-backend-staging"})
  or absent(up{scrape_job="triad-backend-staging"})
  ```
  It returned zero while the target was healthy and reported Health OK after saving. The failure/no-data path has not been deliberately induced.
- A notification policy route matching `service=triad-backend` and `environment=staging` targets `triad-staging-alerts`. A contact-point test email was received. An actual alert-firing-to-inbox delivery and resolved notification have not yet been exercised.
- The datasource name above is what Explore displayed; the immutable datasource UID configured on every dashboard panel has not yet been confirmed.

The following are **not** claimed as verified: current instant-query results and label/cardinality safety for checkout and Outbox series; end-to-end alert notification delivery; fail-path behavior of the Metrics Missing rule; and datasource UID binding for every panel.

A Grafana SLO named `TriAD Backend Staging Availability` (99.9%, 28-day window; UUID `f385l7se830s2hot62w15`) was created during UI exploration. It is exploratory only, not owner-approved, and does not satisfy an SLO acceptance criterion. Do not represent it as an adopted service objective or error-budget policy.


- Hosted OTLP trace ingestion and trace visibility were verified on 2026-11-25; the scoped acceptance is recorded under closed [Issue #141](https://github.com/Thang4869/TriAD-Backend/issues/141). This proves trace ingestion, not metrics scrape health, alert coverage or a service-level objective.
- The application already registers Prometheus metrics for HTTP traffic, checkout, outbox, projections, queues, token-store failures and rate limiting.
- The `/metrics` route is mounted in production only when `METRICS_BEARER_TOKEN` is configured; the route then requires a dedicated Bearer credential. Without the secret, production returns 404.
- The current hosted ingestion design uses Grafana Cloud Metrics Endpoint to scrape the existing Prometheus registry over HTTPS. This is separate from the OTLP trace exporter.
- Prometheus metric names in the source are not evidence that those metrics are queryable in Grafana Cloud. Verify scrape health and query results before provisioning metric alerts.

## Secure Prometheus metrics scrape

The application reuses the existing `prom-client` registry and HTTP request middleware. It does not create a second metric pipeline or expose an unauthenticated production endpoint.

### Render configuration

1. Generate a unique high-entropy token, for example with `openssl rand -hex 32`.
2. Add it to the Render service `triad-api-staging` as the secret environment variable `METRICS_BEARER_TOKEN`. Do not commit it, paste it into chat, or include it in a URL.
3. Deploy the commit containing the protected route. If the secret is absent, production keeps `/metrics` unavailable (404). With the secret configured, requests without a valid Bearer token receive 401.
4. The endpoint sets `Cache-Control: no-store`; authentication compares fixed-length SHA-256 digests with a timing-safe comparison. The credential is not logged or returned.

### Grafana Cloud configuration

Use the Grafana Cloud **Metrics Endpoint** integration (Connections → Metrics Endpoint) with:

- URL: `https://triad-api-staging.onrender.com/metrics/`
- Authentication: **Bearer token**, using the same value stored in Render.
- Scrape interval: begin with the integration's supported default; tune only after observing ingestion and service load.

Grafana documents that Metrics Endpoint scrapes HTTPS Prometheus/OpenMetrics endpoints and supports Bearer authentication: [Metrics Endpoint integration](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-infrastructure/integrations/integration-reference/integration-metrics-endpoint/).

This pull-based design does **not** require a Grafana `metrics:write` token. That credential belongs to push ingestion; do not create or store one for this scrape integration. Keep the Render scrape token separate from the existing Grafana OTLP trace credential.

After configuring the scrape job, verify its health in Grafana Cloud and query representative existing series such as `triad_backend_http_requests_total` and `triad_backend_http_request_duration_seconds_bucket`. Only then mark hosted metrics ingestion complete. Do not infer ingestion from a successful HTTP scrape alone.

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

Alert routing configuration and contact-point test delivery were verified on 2026-12-26. End-to-end notification delivery from a firing alert, resolved notifications and the no-data/failure path still require controlled verification.

## Remaining acceptance work — tracked by [Issue #363](https://github.com/Thang4869/TriAD-Backend/issues/363)

- [x] Configure Grafana Cloud Metrics Endpoint and verify a healthy staging scrape.
- [x] Verify HTTP request counter and latency histogram are queryable from the staging Prometheus datasource.
- [ ] Verify current checkout and Outbox metric series, expected labels and cardinality safety.
- [ ] Confirm the immutable Prometheus datasource UID used by every dashboard panel.
- [x] Create the staging service dashboard and verify the HTTP request-rate, 4xx/5xx-rate and P50/P95/P99 latency queries.
- [x] Configure the staging notification route and contact point; contact-point test email received.
- [ ] Exercise alert firing, recovery/resolution and no-data behavior with a controlled non-production signal; do not induce an outage.
- [ ] Attach final sanitized dashboard/query evidence and verify all remaining acceptance criteria in Issue #363.
- [ ] Reconcile/remove the exploratory 99.9% Grafana SLO unless representative data and explicit owner approval support adopting it. No SLO is currently accepted.

## Safe verification

The request correlation regression tests are:
`tests/unit/shared/middlewares/request-context.middleware.test.ts` and
`tests/unit/shared/middlewares/logger.middleware.test.ts`.

Run the repository CI gates for typecheck, lint, unit/integration, architecture, build, mutation and runtime smoke. A passing CI run verifies code behavior in its test environment; it does not configure Grafana Cloud or prove alert delivery.
