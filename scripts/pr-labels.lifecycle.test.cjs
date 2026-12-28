"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { desiredLabels, syncPullRequestLabels } = require("./pr-labels.cjs");

test("open and draft PRs classify commit types", () => {
  assert.deepEqual(desiredLabels(["fix(auth): repair", "test: cover regression"], false), ["fix", "test", "needs-review"]);
  assert.deepEqual(desiredLabels(["fix: repair"], true), ["fix"]);
});
test("closed PR removes only needs-review without reading commits", async () => {
  const removed = [];
  const github = {
    rest: {
      pulls: { get: async () => ({ data: { state: "closed" } }), listCommits: () => { throw Error("unexpected commit lookup"); } },
      issues: {
        listLabelsOnIssue: "labels",
        removeLabel: async ({ name }) => removed.push(name),
      },
    },
    paginate: async (method) => {
      assert.equal(method, "labels");
      return [{ name: "fix" }, { name: "needs-review" }, { name: "manual-label" }];
    },
  };
  const result = await syncPullRequestLabels(github, { owner: "owner", repo: "repo", pull_number: 1 });
  assert.deepEqual(removed, ["needs-review"]);
  assert.equal(result.skipped, false);
});
