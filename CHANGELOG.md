# Changelog

Notable user-visible and engineering changes are recorded here. The project uses [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) sections and [Semantic Versioning](https://semver.org/) for **published** releases. This file is not evidence that a release tag exists.

## [Unreleased]

## [1.0.0] - 2026-12-06

### Added

- Initial versioned release of the TriAD e-commerce backend API, covering product catalog, cart, order management and transactional COD checkout.
- JWT-based authentication with refresh-token handling, optional TOTP protection and administrative audit logging.
- Transactional Outbox and BullMQ background processing, plus CQRS read-model projections and rebuild tooling.
- Static OpenAPI contract and a reproducible local reviewer workflow.
- CI verification for unit/integration and contract tests, architecture checks, dependency auditing, production-image smoke, full-stack E2E, mutation testing and database recovery.

### Changed

- Product stock, Cart item and Order item invariants reject fractional, non-finite, non-positive and unsafe quantities; cart quantity-change events carry previous/current quantities.
- Persistence and cache JSON boundaries validate runtime values with Zod before Prisma writes or idempotency replay.

### Documentation

- Published reproducible portfolio and engineering evidence, including staging boundaries, CI artifacts, mutation/recovery results and local-only load-test limitations (#322).
- Completed release hygiene and repository metadata review (#321).

### Known limitations

- COD is the implemented production checkout path; no real payment/refund provider or prepared Saga orchestration is wired into production checkout.
- Public staging evidence is limited to read-only health/catalog checks. Full login/cart/checkout E2E runs in isolated CI; checkout load measurements are local and are not production capacity or SLO claims.

## Release procedure

Follow the non-mutating [release dry-run](docs/RELEASING.md) before any tag is created.

1. Confirm exact release commit and green CI; finish the relevant readiness gates.
2. Summarize changes under Added/Changed/Fixed/Security, with referenced issue/PR numbers.
3. Review migrations, compatibility, rollback and deployment configuration in [Operations](docs/OPERATIONS.md).
4. Create a version tag only after review and deploy checks. Never publish or imply `v1.0.0` solely to satisfy a checklist.
5. Record the release date, signed-off SHA and GitHub Release link in this changelog.

**Status:** Release notes are prepared for review; no tag or GitHub Release exists yet.
