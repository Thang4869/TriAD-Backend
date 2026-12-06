# TriAD Backend — Remaining Issues & Audit Findings

**Audit date:** 2026-12-06  
**Repository:** `Thang4869/TriAD-Backend`  
**Baseline:** current default branch `main`; changes from the 2026-11-30 audit are reconciled against merged source and release evidence.  
**Release state:** **v1.0.0 published** — https://github.com/Thang4869/TriAD-Backend/releases/tag/v1.0.0.

This is an evidence-based queue, not a production-readiness certification. “Fixed” means the change is present in the reviewed main-branch source; hosted behavior still requires the stated acceptance evidence.

## P1 — Authentication and identity

### AUTH-01 — OAuth callbacks bypassed configured 2FA

- **Status:** Fixed in main.
- **File:** `src/modules/auth/strategies/oauth2.strategy.ts`
- **Change:** Google and Facebook callback strategies check `user.is2FAEnabled` and fail closed rather than issuing access/refresh tokens.
- **Regression tests:** `tests/unit/modules/auth/oauth2.strategy-registration.test.ts`.
- **Remaining:** This guard is not a complete OAuth + TOTP UX. The frontend OAuth initiation/callback/recovery and OAuth-specific second-factor challenge are not complete. Keep public OAuth disabled until end-to-end flow acceptance.

### AUTH-02 — Email-verification links could bypass 2FA

- **Status:** Fixed in main.
- **Files:** `src/modules/auth/auth.service.ts`, `src/modules/auth/auth.controller.ts` and corresponding auth unit tests.
- **Change:** Already-verified and newly-verified accounts with 2FA enabled receive a one-use pre-auth challenge; authentication cookies are not issued before TOTP.
- **Remaining:** Define and test a per-user invalidation policy for older outstanding verification links after resend or successful verification. Current one-use/expiry behavior does not provide a per-user revocation index.

### OAUTH-03 — Facebook email trust blocks onboarding

- **Status:** Open by design; security decision required.
- **Files:** `src/modules/auth/strategies/oauth2.strategy.ts`, `src/modules/auth/infrastructure/repositories/prisma-auth.repository.ts`.
- **Evidence:** `mapFacebookProfile()` sets `emailVerified: false`; repository/auth resolution rejects unverified identities.
- **Impact:** Facebook sign-in/linking is not usable through this strategy.
- **Next:** Verify exact ownership evidence available from Meta or require separate email/account-link verification. Do not weaken trust checks. Keep Facebook OAuth disabled until implemented and tested.

## P2 — Domain model and payment capability

### DOMAIN-01 — Cart aggregate is not the runtime source of truth

- **Status:** Open.
- **Evidence:** `src/modules/cart/domain/cart.entity.ts` contains the aggregate and domain events, but the active cart application/repository path has not been shown to construct/hydrate and persist through the aggregate.
- **Impact:** Aggregate unit tests do not prove API cart mutations enforce aggregate invariants or publish/persist domain events.
- **Next:** Inspect the actual cart application service/repository path, then either integrate aggregate + outbox with service/API integration tests or explicitly de-scope the unused aggregate/event claims.

### DOMAIN-02 — Mutable CartItem references escaped the aggregate

- **Status:** Fixed in main.
- **Files:** `src/modules/cart/domain/cart.entity.ts`, `tests/unit/modules/cart/cart.entity.test.ts`.
- **Change:** `Cart.items` returns defensive child copies; tests verify mutation of a returned item cannot mutate aggregate state or its pending events.

### CHECKOUT-04 — Saga and external payment are not runtime capabilities

- **Status:** Open / not in current runtime scope.
- **Evidence:** Current checkout is transaction-based COD. No PayPal payment adapter is present; Saga abstractions/tests must not be represented as a live payment workflow.
- **Next, if external payment is approved:** Implement provider create/capture/refund, signed webhook verification, idempotent order/payment reconciliation, durable saga recovery, retry/compensation operator controls, and real end-to-end acceptance.

## P2 — Release and portfolio acceptance

### RELEASE-05 — v1.0.0 release gate

- **Status:** Completed; no longer an open blocker.
- **Evidence:** GitHub Release v1.0.0 is published at https://github.com/Thang4869/TriAD-Backend/releases/tag/v1.0.0. The previous 2026-11-30 audit text stating “NOT RELEASED” and dry-run exit 2 describes the historical state only.
- **Follow-up:** Future releases must continue to use reviewed tags, versioned changelog notes, green required CI for the exact SHA and maintainer approval. See RELEASING.md.

### PORTFOLIO-06 — Hosted demo evidence is not a full hosted journey

- **Status:** Partially complete; hosted credentialed acceptance remains open.
- **Evidence:** PR #322 updated portfolio/evidence documentation. Static/read-only smoke and isolated CI E2E are distinct from a credentialed login → cart → checkout journey against hosted staging.
- **Next:** Run the hosted journey with a safe seeded test account; attach exact commit SHA, environment, workflow/run URL and sanitized artifacts. Do not expose credentials or real user data.

## P2/P3 — Quality and operational verification

### QUALITY-07 — Repository-wide formatting gate

- **Status:** Needs re-verification on current main.
- **Historical evidence:** The 2026-11-30 audit reported 17 files failing `npm run format:check`. That historical result must not be presented as a current measurement.
- **Next:** Run `npm run format:check` on current main. If it fails, list the exact current files and address formatting in a separate reviewable change.

### SECURITY-08 — Dependency audit

- **Status:** Not certified clean; current findings require review.
- **Historical evidence:** The 2026-11-30 audit could not reach npm advisory service (ECONNRESET), so vulnerability status was unknown at that time. A later production audit workflow reported one critical finding; inspect the exact current report/run and dependency path before deciding remediation.
- **Next:** Re-run production and full dependency audits from a network that can reach the registry; save JSON/SARIF or workflow artifacts, identify direct/transitive dependency and fixed version, update lockfile, then rerun audit and CI. Do not call an unavailable audit “PASS”.

### OPS-09 — Backup continuity and recovery objectives

- **Status:** Backup/restore demo acceptance completed; production continuity not established.
- **Evidence/limits:** A successful encrypted backup and disposable restore do not prove continuous scheduled execution, Redis queue persistence, Neon PITR entitlement, or guaranteed production RTO/RPO.
- **Next:** Record daily backup receipts and multiple consecutive restore drills; document actual provider retention/restore limits and measured RPO/RTO. Keep any unsupported production guarantee explicitly out of claims.

### OBS-10 — Observability SLO and alert operations

- **Status:** Partial.
- **Evidence:** Hosted OTLP trace ingestion and Grafana visibility were accepted under Issue #141.
- **Next:** Add actionable service dashboards, alert rules, runbook links, trace/log correlation and measured SLO/burn-rate for critical flows. Trace visibility alone is not operational alert coverage.

### DOC-11 — Interview and architecture evidence

- **Status:** Open.
- **Next:** Create an interview Q&A / architecture decision guide tied to real code, tests, ADRs and workflow evidence. Clearly separate implemented runtime capabilities from interfaces, prototypes and future scope.

## Verification record and interpretation

The 2026-11-30 audit recorded:
- Full suite before final hardening: 191 files / 2,049 tests PASS.
- Post-hardening unit suite: 161 files / 1,847 tests PASS; targeted regression suite: 4 files / 139 tests PASS.
- Typecheck, lint, build and architecture check passed for the then-current working tree.
- npm audit could not complete due to registry ECONNRESET.

These are historical measurements, not a claim that the current main branch has just rerun the same commands. Check the workflow run and exact SHA before quoting them as current.

## Closure policy

Close an item only with a reviewed merged commit and evidence matching the acceptance scope. Unit tests, CI, static smoke, isolated full-stack tests and hosted credentialed tests prove different things. Record the exact environment and SHA. Never infer production readiness from a score, closed Issue, passing unit suite or successful read-only smoke alone.
