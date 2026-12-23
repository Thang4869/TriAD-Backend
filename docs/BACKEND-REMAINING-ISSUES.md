# TriAD Backend — Remaining Issues & Audit Findings

**Audit date:** 2026-12-24

**Repository:** `Thang4869/TriAD-Backend`
**Baseline:** `main` at `933ad8b488ce7f64bcf2f2828baaa190b5c72654` (2026-12-24); statuses below are reconciled against the currently verified GitHub Issues and merged PRs.  
**Release state:** **v1.0.0 published** — https://github.com/Thang4869/TriAD-Backend/releases/tag/v1.0.0.

This is an evidence-based queue, not a production-readiness certification. “Fixed” means the change is present in the reviewed main-branch source; hosted behavior still requires the stated acceptance evidence.

## P1 — Authentication and identity

### AUTH-01 — OAuth callbacks bypassed configured 2FA

- **Status:** Implemented on `main` through [PR #331](https://github.com/Thang4869/TriAD-Backend/pull/331), with OAuth TOTP hardening in [PR #334](https://github.com/Thang4869/TriAD-Backend/pull/334), [PR #339](https://github.com/Thang4869/TriAD-Backend/pull/339) and [PR #345](https://github.com/Thang4869/TriAD-Backend/pull/345). Hosted Google OAuth + TOTP acceptance remains pending.
- **File:** `src/modules/auth/strategies/oauth2.strategy.ts`
- **Change:** Google and Facebook callback strategies check `user.is2FAEnabled`; 2FA-enabled users receive a short-lived pre-auth challenge and no access/refresh tokens before TOTP.
- **Regression tests:** `tests/unit/modules/auth/oauth2.strategy-registration.test.ts`.
- **Remaining:** The latest implementation uses a five-minute opaque, one-time exchange code stored by SHA-256 digest; TOTP validation remains required before session issuance. Hosted Google OAuth + TOTP acceptance is tracked separately in Frontend Issue #160; source/CI completion is not staging acceptance.

### AUTH-02 — Email-verification links could bypass 2FA

- **Status:** Fixed in main.
- **Files:** `src/modules/auth/auth.service.ts`, `src/modules/auth/auth.controller.ts` and corresponding auth unit tests.
- **Change:** Already-verified and newly-verified accounts with 2FA enabled receive a one-use pre-auth challenge; authentication cookies are not issued before TOTP.
- **Completed:** Durable resend is implemented through the Outbox and merged in [PR #368](https://github.com/Thang4869/TriAD-Backend/pull/368), closing [Issue #361](https://github.com/Thang4869/TriAD-Backend/issues/361). Older verification-link invalidation is implemented and tracked as completed by [Issue #362](https://github.com/Thang4869/TriAD-Backend/issues/362). These code/CI closures do not establish hosted SMTP delivery; see [Issue #360](https://github.com/Thang4869/TriAD-Backend/issues/360).

### OAUTH-03 — Facebook email trust and account linking

- **Status:** Secure identity fallback is implemented on `main` through [PR #331](https://github.com/Thang4869/TriAD-Backend/pull/331) and [PR #336](https://github.com/Thang4869/TriAD-Backend/pull/336). Facebook remains disabled by default; provider configuration and hosted acceptance are still pending.
- **Files:** `src/config/index.ts`, `src/modules/auth/auth.routes.ts`, `src/modules/auth/strategies/oauth2.strategy.ts`, `src/modules/auth/auth.service.ts`, `src/modules/auth/infrastructure/repositories/prisma-auth.repository.ts`.
- **Policy:** `FACEBOOK_OAUTH_ENABLED` defaults to `false`; credentials alone cannot enable the provider. Facebook email is always treated as unverified because the current profile contract does not provide trusted verification evidence.
- **Existing email:** An unverified Facebook email cannot link to an existing account. No automatic account linking by matching email is permitted.
- **New account:** A new Facebook identity remains unverified and cannot receive a session until the user completes the independent email-verification link. The registration outbox delivers that verification email; the callback returns an explicit verification-required handoff to the frontend.
- **Existing email collision:** The frontend tells the user to sign in through the existing account method; it does not claim a verification email was sent and does not auto-link the Facebook identity.
- **Enablement:** Keep the provider disabled until Meta app settings, callback configuration, email-verification delivery and hosted acceptance have been confirmed. Enabling requires both backend `FACEBOOK_OAUTH_ENABLED=true` and frontend `VITE_FACEBOOK_OAUTH_ENABLED=true`; the frontend flag only controls visibility and is not a security boundary. Do not change the mapper to `emailVerified: true` without a documented trusted signal.

## P2 — Domain model and payment capability

### DOMAIN-01 — Cart aggregate runtime integration

- **Status:** Fixed in main (PR #327); inactive-product guard extended in PR #330.
- **Files:** `src/modules/cart/cart.service.ts`, `src/modules/cart/infrastructure/repositories/prisma-cart.repository.ts`, `src/modules/cart/application/ports/cart.repository.port.ts`.
- **Evidence:** Cart mutations execute through aggregate hydration and invariant enforcement inside the repository transaction. Domain events are persisted to Outbox in the same transaction. Integration coverage: `tests/integration/cart.repository.test.ts`; unit regression coverage includes `tests/unit/modules/cart/cart.service.test.ts`.
- **Additional integrity guard:** PR #330 rejects inactive products during cart mutations and adds corresponding unit coverage.
- **Acceptance:** Runtime integration is implemented on main. Continue running repository integration and hosted cart smoke tests as release verification; do not re-implement the aggregate.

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

- **Status:** Historical measurement only; current main has not been re-measured for this register.
- **Historical evidence:** The 2026-11-30 audit reported 17 files failing `npm run format:check`. This is not a current measurement.
- **Next:** Run `npm run format:check` on an exact current-main checkout and record the output before claiming PASS.

### SECURITY-08 — Dependency audit

- **Status:** No current all-severity inventory is certified by this register.
- **Historical evidence:** The 2026-11-30 audit could not reach npm advisory service (ECONNRESET), and a later historical production report contained one critical finding. The dependency-audit gate passed in PR #368, but that gate result is not a reviewed all-severity inventory for every package.
- **Next:** Re-run production and full dependency audits on an exact current-main checkout; retain both JSON reports and review every severity before claiming a clean inventory.

### OPS-09 — Backup continuity and recovery objectives

- **Status:** Backup/restore demo acceptance completed; production continuity not established.
- **Evidence/limits:** A successful encrypted backup and disposable restore do not prove continuous scheduled execution, Redis queue persistence, Neon PITR entitlement, or guaranteed production RTO/RPO.
- **Next:** Record daily backup receipts and multiple consecutive restore drills; document actual provider retention/restore limits and measured RPO/RTO. Keep any unsupported production guarantee explicitly out of claims.

### OBS-10 — Observability SLO and alert operations

- **Status:** Partial; hosted OTLP trace visibility was accepted under closed [Issue #141](https://github.com/Thang4869/TriAD-Backend/issues/141). Metrics scrape, datasource verification, dashboard and alert operations remain open under [Issue #363](https://github.com/Thang4869/TriAD-Backend/issues/363).
- **Evidence/limit:** Trace ingestion does not prove Prometheus metrics ingestion, dashboard correctness, alert delivery or an approved SLO.

### DOC-11 — Interview and architecture evidence

- **Status:** Completed in scope; [Issue #364](https://github.com/Thang4869/TriAD-Backend/issues/364) was closed as completed on 2026-12-20. Keep the guide's claims aligned with source, tests and operational evidence; do not expand its scope implicitly.

## Current operational follow-ups — 2026-12-24

The following child Issues remain open in GitHub and require the stated environment evidence:

- [#358 — Hosted login → cart → COD checkout journey](https://github.com/Thang4869/TriAD-Backend/issues/358): staging credentialed acceptance.
- [#359 — Staging Outbox relay recovery with Redis/BullMQ](https://github.com/Thang4869/TriAD-Backend/issues/359): real staging queue/relay recovery drill.
- [#360 — Staging verification-email delivery and SMTP recovery](https://github.com/Thang4869/TriAD-Backend/issues/360): controlled mailbox delivery and failure/replay evidence.
- [#363 — Grafana metrics ingestion and service dashboard](https://github.com/Thang4869/TriAD-Backend/issues/363): hosted scrape, datasource, dashboard and alert verification.

Completed follow-ups: [#361](https://github.com/Thang4869/TriAD-Backend/issues/361) (durable resend, merged [PR #368](https://github.com/Thang4869/TriAD-Backend/pull/368)), [#362](https://github.com/Thang4869/TriAD-Backend/issues/362) (verification-link invalidation), and [#364](https://github.com/Thang4869/TriAD-Backend/issues/364) (architecture/interview guide). Issue #365 tracks this documentation reconciliation and remains open until its reviewed change is merged.

## Verification record and interpretation

The 2026-11-30 audit recorded:

- Full suite before final hardening: 191 files / 2,049 tests PASS.
- Post-hardening unit suite: 161 files / 1,847 tests PASS; targeted regression suite: 4 files / 139 tests PASS.
- Typecheck, lint, build and architecture check passed for the then-current working tree.
- npm audit could not complete due to registry ECONNRESET.

These are historical measurements, not a claim that the current main branch has just rerun the same commands. Check the workflow run and exact SHA before quoting them as current.

## Closure policy

Close an item only with a reviewed merged commit and evidence matching the acceptance scope. Unit tests, CI, static smoke, isolated full-stack tests and hosted credentialed tests prove different things. Record the exact environment and SHA. Never infer production readiness from a score, closed Issue, passing unit suite or successful read-only smoke alone.
