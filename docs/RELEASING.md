# Release procedure

TriAD Backend is an application service. Releases are GitHub releases backed by reviewed Git tags; do not publish this repository to npm.

## 1. Non-mutating dry-run

Run from the repository root:

```powershell
npm run release:dry-run -- origin/main
```

The script resolves the requested immutable Git ref and reads `package.json`, `package-lock.json`, and `CHANGELOG.md` from that ref. It checks:

- the package version is valid SemVer;
- package and lockfile versions match;
- the proposed `vX.Y.Z` tag is a valid Git ref;
- the tag does not already exist locally or on `origin`;
- the changelog contains a versioned release heading for that version.

Exit code `0` means these metadata checks pass. Exit code `2` means one or more release blockers remain. Exit code `1` means the target ref or repository metadata could not be inspected.

**The dry-run is read-only.** It never creates a tag, pushes a ref, creates a GitHub Release, or publishes an npm package. It does not replace the maintainer's required CI, migration, compatibility, deployment, rollback, or security review.

## Current preflight record

A non-mutating dry-run was executed on 2026-11-30 against `origin/main` at `db237dcfdf5b575926c49b756c634a02c4970634`. SemVer, package/lockfile version match, Git tag syntax, and local/remote tag availability all passed for `v1.0.0`. The run correctly returned exit code `2` because `CHANGELOG.md` still contains only `[Unreleased]` and no versioned `1.0.0` section. No tag was created, pushed, or published.

## 2. Maintainer release gates

Before creating a real release:

1. Merge the reviewed PR to `main`; select the exact commit SHA to release.
2. Confirm all required CI checks are green for that SHA, including unit/integration coverage, dependency audit, production image smoke, full-stack E2E and backup/restore acceptance.
3. Review migrations, compatibility, deployment configuration and rollback steps in [Operations](OPERATIONS.md).
4. Move the release notes from `[Unreleased]` to `[X.Y.Z] - YYYY-MM-DD` in [CHANGELOG.md](../CHANGELOG.md), with issue/PR references.
5. Run `npm run release:dry-run -- main` and resolve every blocker.
6. Obtain explicit maintainer approval before creating an annotated tag or pushing it.
7. Create the GitHub Release from that tag; verify repository metadata and links, then record the release date, SHA and URL in the changelog.

Do not create `v1.0.0` simply because the package manifest currently contains `1.0.0`. A manifest version is not evidence of a published release.
