# Portfolio and reviewer evidence

**Last checked:** 2026-12-06

This page separates reproducible source-level checks, hosted CI artifacts, local performance observations, and deployment claims. A green workflow does not establish production availability or an SLO.

## 1. Public API contract

- Static contract: [openapi.json](openapi.json)
- Generation and security boundary: [OPENAPI.md](OPENAPI.md)
- Regenerate: `npm run openapi:export`
- Verify DTO/route compatibility: `npm run test:contract`

The artifact currently documents 36 `/api/*` paths. Its server is pinned to `http://localhost:5000`; it is not a deployed backend URL. Swagger UI and Prometheus metrics remain disabled by production routing.

## 2. Hosted HTTPS staging demo

- Frontend: [triad-staging-three.vercel.app](https://triad-staging-three.vercel.app)
- Backend health: [triad-api-staging.onrender.com/health/ready](https://triad-api-staging.onrender.com/health/ready)
- Backend catalog is routed through the frontend origin at `/api/products`.

A read-only smoke check passed on 2026-11-30 at 03:13 (+07:00), with all five checks successful:

| Check                    | Result |
| ------------------------ | -----: |
| Backend `/health/live`   |    200 |
| Backend `/health/ready`  |    200 |
| Frontend `/api/products` |    200 |
| Backend `/metrics`       |    404 |
| Frontend `/api/docs`     |    404 |

The 404 responses are intentional: public staging does not expose metrics or Swagger UI. Render Free may spin down while idle; the first 10-second smoke attempt timed out, then the read-only check passed with a 50-second timeout after the service woke. No credentials or write requests were used. This confirms the HTTPS read-only surface only, not a hosted login/cart/checkout journey.

## 3. Reproduce the local backend

Requirements: Node.js 22.22+ in the Node 22 line, npm, Docker and Docker Compose.

```powershell
npm ci
Copy-Item .env.example .env
docker compose up -d postgres redis jaeger
npm run prisma:migrate
npm run seed
npm run dev
```

Replace the example JWT/TOTP values in the local `.env`; never reuse them outside local development.

In a second terminal, run the checks that do not require a deployed provider:

```powershell
npm run test:contract
npm run test:unit
npm run test:integration
npm run typecheck
npm run lint
npm run architecture:check
npm run build
```

Integration tests require isolated PostgreSQL and Redis resources. Never point these commands at a production database.

The local reviewer flow exposes:

- API: `http://localhost:5000`
- Swagger UI: `http://localhost:5000/api/docs`
- Health/readiness: `/health`, `/health/live`, `/health/ready`
- Local Jaeger: `http://localhost:16686`

The documented production checkout path is COD and transaction-based. Prepared Saga state machines and payment/refund orchestration are not wired into the production checkout runtime.

## 4. Reproducible verification

The commands in section 3 are the reviewer reproduction path. Historical local working-tree counts from 2026-11-30 are intentionally not presented as current CI metrics: they were not tied to an immutable commit or retained workflow artifact.

The latest main-branch CI evidence is [CI run #647](https://github.com/Thang4869/TriAD-Backend/actions/runs/47593864503), on merge commit `bac8a9e1299113903d6e04f3c29e9dba080f7256` (2026-12-06). At the time this page was checked, these jobs had completed successfully:

- Unit & Integration Tests, including `npm run test:coverage`
- Dependency Audit (high/critical gate)
- PostgreSQL Backup Restore Drill (I9)
- Build Application
- Lint & Type Check, including architecture checks
- Production Image Runtime Smoke

The Frontend ↔ Backend E2E job was still running when this evidence page was updated. Check the run page for its final result; do not treat it as passed until GitHub reports a successful conclusion.

The run publishes these downloadable artifacts:

- `coverage-report` — [CI run #647](https://github.com/Thang4869/TriAD-Backend/actions/runs/47593864503), retained until 2026-12-13
- `production-image-smoke-logs` — same run, retained until 2026-12-13
- `dependency-audit-report` — same run, retained until 2026-12-20
- `dist` — same run, retained until 2026-12-09

Use the workflow artifact itself for exact coverage values and audit details. This page deliberately does not copy unverified test counts or coverage percentages.

## 5. Hosted CI, mutation and recovery evidence

### Mutation testing

[Mutation testing run #199](https://github.com/Thang4869/TriAD-Backend/actions/runs/47593864443) passed on the same main commit `bac8a9e1299113903d6e04f3c29e9dba080f7256` (2026-12-06). Its `mutation-report` artifact is retained until 2027-03-06. The selected mutation scope and exclusions are documented in [MUTATION_TESTING.md](MUTATION_TESTING.md); the score must not be generalized to excluded infrastructure or integration code.

### Runtime recovery

[CI run #647](https://github.com/Thang4869/TriAD-Backend/actions/runs/47593864503) passed the PostgreSQL Backup Restore Drill (I9) on the current main commit. This is repeatable CI recovery evidence for the database backup/restore workflow.

[Full runtime recovery acceptance #20](https://github.com/Thang4869/TriAD-Backend/actions/runs/45692904431) passed on 2026-11-25 for PR commit `5c9e2f1`. Its artifact retention was scheduled through 2026-12-09. This is a specific acceptance run on that commit, not a claim that every later commit repeated the full runtime drill.

## 6. Checkout load evidence

[performance/checkout-benchmark-2026-11-11.md](performance/checkout-benchmark-2026-11-11.md) records the original k6 run, the scenario/idempotency isolation correction, and the 2026-11-14 local rerun.

The 2026-11-14 local rerun used 10 VUs and two minutes per workload. Both baseline and hot-product contention met the configured latency and failure-rate thresholds, with zero observed failures, transaction conflicts, or retries. The report also preserves earlier failed/partial runs rather than rewriting them.

These are **local isolated-container measurements**, not hosted staging or production capacity results. Raw k6 JSON files were retained outside Git and are not included as repository artifacts. Do not present the numbers as production throughput or an approved SLO.

Reproduction scripts:

```bash
npm run perf:checkout:seed
npm run perf:checkout:baseline
npm run perf:checkout:contention
```

Use only the dedicated local performance database and Redis namespace described in the benchmark report. Never run the destructive fixture or benchmark commands against staging or production.

## 7. Claims that remain out of scope

- The public staging demo has only passed read-only health/catalog checks; authenticated loginâ†’cartâ†’checkout has not been independently verified against the hosted staging database. The full journey is covered by the isolated Frontend â†” Backend CI E2E run.
- No production RTO, RPO, availability SLO, or capacity guarantee is claimed.
- No real payment/refund provider is production-wired.
- Prepared Saga orchestration is not the active production checkout path.
- Hosted OTLP ingestion evidence is documented separately in [OTEL_STAGING_ACCEPTANCE.md](OTEL_STAGING_ACCEPTANCE.md); it is not proof of complete tracing coverage or production SLO.

Use only the linked workflow artifacts and the stated environment when describing project evidence in a CV or portfolio.
