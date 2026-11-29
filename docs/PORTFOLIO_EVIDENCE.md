# Portfolio and reviewer evidence

**Last checked:** 2026-11-30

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

## 4. Current working-tree verification

The local working tree was validated on 2026-11-30 after the G2/G3 and documentation changes. These results are **not yet attached to a commit or GitHub Actions run**:

- Unit tests: 161 files, 1,847 tests passed
- Integration tests: 30 files, 208 tests passed using isolated Testcontainers PostgreSQL/Redis
- Typecheck, lint, build, OpenAPI contract tests and architecture check: passed
- Architecture: 289 modules / 532 dependencies, no dependency violations
- Prettier: all changed source, test, OpenAPI and release/evidence files passed targeted formatting checks
- The repository-wide `npm run format:check` still reports pre-existing formatting failures in other files; the baseline `README.md` also fails the same Prettier check before these edits.

## 5. Hosted CI evidence

The latest main-branch CI run checked here is [CI #633](https://github.com/Thang4869/TriAD-Backend/actions/runs/46303742110), on commit `db237dcfdf5b575926c49b756c634a02c4970634` (2026-11-29). All eight jobs completed successfully:

- Unit & Integration Tests
- Dependency Audit (high/critical gate)
- PostgreSQL Backup Restore Drill
- Build Application
- Lint & Type Check
- Production Image Runtime Smoke
- Frontend â†” Backend E2E
- Build & Push Docker Image

Artifacts from that run include:

- `coverage-report` â€” retained until 2026-12-06
- `fullstack-playwright-report` â€” retained until 2026-12-06
- `production-image-smoke-logs` â€” retained until 2026-12-06
- `dependency-audit-report` â€” retained until 2026-12-13
- `dist` â€” retained until 2026-12-02

The artifact links are available from the [CI #633 run page](https://github.com/Thang4869/TriAD-Backend/actions/runs/46303742110).

### Mutation testing

[Mutation testing #180](https://github.com/Thang4869/TriAD-Backend/actions/runs/46303742175) passed on the same main commit `db237dc` (2026-11-29). Its `mutation-report` artifact is retained until 2027-02-27. The selected mutation scope and exclusions are documented in [MUTATION_TESTING.md](MUTATION_TESTING.md); the score must not be generalized to excluded infrastructure or integration code.

### Runtime recovery

[Full runtime recovery acceptance #20](https://github.com/Thang4869/TriAD-Backend/actions/runs/45692904431) passed on 2026-11-25 for PR commit `5c9e2f1`. The `recovery-runtime-evidence` artifact is retained until 2026-12-09. This is a specific acceptance run on that commit, not a claim that every later commit has repeated the same drill.

The latest main CI run also passed its PostgreSQL backup/restore drill; see CI #633 above.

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
