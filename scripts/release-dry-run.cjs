"use strict";

const { execFileSync } = require("node:child_process");

function git(args) {
  return execFileSync("git", args, {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function gitSucceeds(args) {
  try {
    execFileSync("git", args, {
      cwd: process.cwd(),
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function readAt(ref, file) {
  return git(["show", `${ref}:${file}`]);
}

function isSemVer(version) {
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
    version,
  );
}

function runReleaseDryRun(targetRef = "HEAD") {
  const sha = git(["rev-parse", "--verify", `${targetRef}^{commit}`]);
  const packageMetadata = JSON.parse(readAt(targetRef, "package.json"));
  const lockMetadata = JSON.parse(readAt(targetRef, "package-lock.json"));
  const changelog = readAt(targetRef, "CHANGELOG.md");
  const version = packageMetadata.version;
  const tag = `v${version}`;
  const blockers = [];

  const semverValid = isSemVer(version);
  const lockVersionMatches = lockMetadata.version === version;
  const tagRefValid = gitSucceeds(["check-ref-format", `refs/tags/${tag}`]);
  const localTagExists = git(["tag", "--list", tag]).length > 0;
  const remoteTagExists =
    git([
      "ls-remote",
      "--tags",
      "origin",
      `refs/tags/${tag}`,
      `refs/tags/${tag}^{}`,
    ]).length > 0;
  const changelogHasRelease = changelog.split(/\r?\n/).some((line) => {
    const heading = line.trim();
    return (
      heading === `## [${version}]` || heading.startsWith(`## [${version}] - `)
    );
  });

  if (!semverValid) blockers.push("package.json version is not valid SemVer");
  if (!lockVersionMatches)
    blockers.push("package-lock.json version does not match package.json");
  if (!tagRefValid) blockers.push("tag name is not a valid Git ref");
  if (localTagExists) blockers.push(`local tag ${tag} already exists`);
  if (remoteTagExists) blockers.push(`remote tag ${tag} already exists`);
  if (!changelogHasRelease) {
    blockers.push(
      `CHANGELOG.md has no versioned release section for ${version}`,
    );
  }

  const report = {
    mode: "dry-run",
    targetRef,
    targetSha: sha,
    version,
    proposedTag: tag,
    checks: {
      semverValid,
      lockVersionMatches,
      tagRefValid,
      localTagExists,
      remoteTagExists,
      changelogHasRelease,
    },
    blockers,
    tagCreated: false,
    pushed: false,
    published: false,
  };

  console.log(JSON.stringify(report, null, 2));
  return blockers.length === 0 ? 0 : 2;
}

if (require.main === module) {
  const targetRef = process.argv[2] || "HEAD";
  try {
    process.exitCode = runReleaseDryRun(targetRef);
  } catch (error) {
    console.error(
      `Release dry-run could not inspect ${targetRef}: ${error.message}`,
    );
    process.exitCode = 1;
  }
}

module.exports = { isSemVer, runReleaseDryRun };
