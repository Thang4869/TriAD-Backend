# TriAD Backend â€” Remaining Issues & Audit Findings

**Audit date:** 2026-11-30
**Repository:** `Thang4869/TriAD-Backend`
**Local branch at audit:** `commit-30112026`
**Base HEAD:** `db237dcfdf5b575926c49b756c634a02c4970634`
**Release state:** NOT RELEASED. No tag, GitHub Release, or package publication was created.

This is an evidence-based work queue, not a claim that the application is production-ready. Findings are classified by impact and separated into fixed-in-working-tree, open implementation gaps, and environment-blocked verification.

## P1 â€” Authentication / session integrity

### AUTH-01 â€” OAuth callbacks bypassed configured 2FA

- **Status:** Fixed in the current working tree; not committed or deployed.
- **Affected file:** `src/modules/auth/strategies/oauth2.strategy.ts`
- **Root cause:** Both Google and Facebook strategies called `generateTokens()` directly after resolving the OAuth identity. They did not check `user.is2FAEnabled`, unlike password login.
- **Change:** Both strategies now fail closed with `AuthenticationError` for 2FA-enabled accounts. They do not issue access or refresh tokens.
- **Regression tests:** `tests/unit/modules/auth/oauth2.strategy-registration.test.ts` covers both providers and verifies that token issuance is not called.

**Remaining:** This is a security guard, not a complete OAuth+TOTP UX. Frontend OAuth initiation, callback recovery, and a supported second-factor challenge flow remain unimplemented. Do not enable public OAuth until the full flow is designed and tested.

### AUTH-02 â€” Stale email-verification links could bypass 2FA

- **Status:** Fixed in the current working tree; not committed or deployed.
- **Affected files:**
  - `src/modules/auth/auth.service.ts`
  - `src/modules/auth/auth.controller.ts`
  - `tests/unit/modules/auth/auth.service.test.ts`
  - `tests/unit/modules/auth/auth.controller.test.ts`
- **Root cause:** The already-verified branch of `verifyEmail()` issued full access/refresh tokens even if the user had since enabled 2FA. Multiple outstanding verification links can exist after resending.
- **Change:** Already-verified and newly-verified users with 2FA enabled now receive a one-use pre-auth challenge; the controller does not set authentication cookies before TOTP.
- **Regression tests:** Cover both service branches and controller response/cookie behavior.

**Remaining:** Verification-token lifecycle still needs a deliberate policy for invalidating older outstanding links after resend/first successful verification. Current links are individually one-use and expire after 15 minutes; there is no per-user revocation index.

## P2 â€” Domain model and feature completeness

### DOMAIN-01 â€” Cart aggregate is not part of the runtime path

- **Status:** Open.
- **Evidence:** No runtime construction of `Cart.create()`, `Cart.hydrate()`, or `new Cart()` exists outside `src/modules/cart/domain/cart.entity.ts`. The active CartService/repository path performs persistence directly.
- **Impact:** Cart domain events and aggregate invariants are not the runtime source of truth. Unit tests for the aggregate alone do not prove API mutations publish/persist those events.
- **Next:** Decide whether to wire the aggregate through the cart application service and outbox, or remove/de-scope unused aggregate/event claims. Add HTTP/service integration tests that prove the selected behavior.

### DOMAIN-02 â€” Mutable CartItem references escaped the aggregate

- **Status:** Fixed in the current working tree; not committed or deployed.
- **Affected files:**
  - `src/modules/cart/domain/cart.entity.ts`
  - `tests/unit/modules/cart/cart.entity.test.ts`
- **Root cause:** `Cart.items` returned internal mutable child entities. Callers could mutate quantity or invoke child methods without going through aggregate methods or raising aggregate events.
- **Change:** The getter now returns defensive child copies.
- **Regression test:** Mutates a returned child and confirms aggregate quantity, total, item count, and pending events remain unchanged.

### OAUTH-03 â€” Facebook email trust is intentionally unresolved, but currently blocks normal onboarding

- **Status:** Open.
- **Affected files:**
  - `src/modules/auth/strategies/oauth2.strategy.ts`
  - `src/modules/auth/infrastructure/repositories/prisma-auth.repository.ts`
- **Evidence:** `mapFacebookProfile()` always sets `emailVerified: false`; repository identity resolution rejects unverified providers from linking existing users and creates new identities as unverified. AuthService then rejects unverified identities.
- **Impact:** New Facebook sign-in and linking an existing account are not usable through this strategy. Do not weaken the trust check to make the feature appear functional.
- **Next:** Confirm the exact Meta API evidence available for verified email ownership, or require an explicit separate account-link verification flow. Keep Facebook OAuth disabled until then.

### CHECKOUT-04 â€” Saga and payment provider are not production runtime capabilities

- **Status:** Open / explicitly out of runtime scope.
- **Evidence:** `CheckoutSaga` is not instantiated by runtime source. No PayPal/payment adapter exists. The active checkout path is transaction-based COD.
- **Impact:** Saga/payment interfaces and unit tests must not be described as an implemented end-to-end payment workflow.
- **Next:** Before enabling external payment, implement provider create/capture/refund, signed webhook verification, idempotent reconciliation, durable saga recovery, compensation retry/operator controls, and real end-to-end acceptance.

## P2 â€” Release and portfolio acceptance

### RELEASE-05 â€” v1.0.0 release gate remains blocked

- **Status:** Open; not released.
- **Evidence:** `npm run release:dry-run -- origin/main` on base SHA `db237dc` passed SemVer, package/lockfile parity, Git ref syntax, and local/remote tag-collision checks. It returned exit code 2 because `CHANGELOG.md` contains only `[Unreleased]`, not a versioned `[1.0.0]` release section.
- **Policy:** Do not create `v1.0.0` merely because the package manifest says `1.0.0`. Require reviewed release notes, a clean reviewed commit, green CI for that exact SHA, and maintainer sign-off.

### PORTFOLIO-06 â€” Hosted demo evidence is read-only, not a full hosted journey

- **Status:** Open.
- **Evidence:** Staging smoke is 5/5 for health/live, readiness, catalog, and intentionally protected metrics/Swagger routes. Login â†’ cart â†’ checkout has been tested in isolated CI, not as a credentialed hosted-staging journey.
- **Next:** Provide a safe seeded test account and execute a credentialed HTTPS journey without exposing secrets or production-only endpoints. Attach exact run, SHA, environment, and artifacts.

## P2/P3 â€” Quality and verification blockers

### QUALITY-07 â€” Repository-wide formatting gate is not clean

- **Status:** Open.
- **Evidence:** `npm run format:check` reported 17 files. The baseline `README.md` also failed Prettier before the current documentation edits. Changed source/test/OpenAPI/release files are checked separately.
- **Next:** Normalize the 17 files in a dedicated, reviewable formatting-only change; do not hide this result by formatting unrelated files during functional fixes.

### SECURITY-08 â€” Dependency audit could not reach the npm advisory service

- **Status:** Environment blocked; vulnerability status unknown.
- **Command:** `npm audit --omit=dev --audit-level=high`
- **Result:** npm registry audit endpoint failed with `ECONNRESET`. This is not a clean audit result.
- **Next:** Retry from a network that can reach the npm advisory endpoint, save the audit JSON/report, and review production and development dependency findings separately.

## Verification record

- Full test suite before the final authentication/cart hardening: **191 files / 2,049 tests PASS** (30 Nov 2026).
- After the hardening changes: **161 unit files / 1,847 tests PASS**.
- Targeted regression suite: **4 files / 139 tests PASS**.
- ESLint: PASS.
- Build: PASS.
- Architecture check: PASS â€” 289 modules / 533 dependencies, no violations.
- Typecheck: PASS after narrowing the new `verifyEmail()` union in the test.
- Targeted Prettier check still needs to be rerun after formatting the final auth service test.
- GitHub CI, quality-gates, and mutation-testing runs for base SHA `db237dc` were green before these local changes; they do not validate the uncommitted working tree.
- `npm audit`: not completed because the registry endpoint reset the connection.

## Release hold

The repository remains unreleased. G2/G3, #149, and #150 remain PARTIAL/open until every relevant implementation gap and acceptance criterion has evidence from a reviewed commit and the exact deployed/test environment. No score, CI pass, or local unit-test result alone changes that status.
