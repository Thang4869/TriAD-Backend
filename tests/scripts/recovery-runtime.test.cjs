const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  assertFixture,
  trustedEdgeHeaders,
} = require("../../scripts/acceptance/recovery-fixture.cjs");
const fs = require("node:fs");
const path = require("node:path");
const environment = {
  RECOVERY_RUNTIME_ENABLED: "true",
  RECOVERY_PREFIX: "triad-runtime-recovery-123",
  DATABASE_URL:
    "postgresql://test:test@triad-runtime-recovery-123-pg:5432/triad_recovery_source",
  REDIS_URL: "redis://triad-runtime-recovery-123-redis:6379",
};
test("only permits explicitly owned disposable recovery source/target phases", () => {
  assert.doesNotThrow(() => assertFixture("seed", environment));
  assert.doesNotThrow(() =>
    assertFixture("prepare", {
      ...environment,
      DATABASE_URL: environment.DATABASE_URL.replace("source", "target"),
    }),
  );
  assert.throws(() => assertFixture("prepare", environment));
  assert.throws(() => assertFixture("unknown", environment));
});
test("refuses external credentials/hosts, unexpected databases and Redis", () => {
  for (const overrides of [
    { RECOVERY_RUNTIME_ENABLED: "false" },
    { RECOVERY_PREFIX: "staging" },
    {
      DATABASE_URL:
        "postgresql://operator:private@production.example/triad_recovery_source",
    },
    { DATABASE_URL: environment.DATABASE_URL + "?schema=public" },
    {
      DATABASE_URL: environment.DATABASE_URL.replace(
        "triad_recovery_source",
        "triad_staging",
      ),
    },
    { REDIS_URL: "redis://production.example:6379" },
  ])
    assert.throws(() =>
      assertFixture("seed", { ...environment, ...overrides }),
    );
});

test("starts the production recovery API with a valid disposable edge secret", () => {
  const script = fs.readFileSync(
    path.resolve(__dirname, "../../scripts/acceptance/recovery-runtime.sh"),
    "utf8",
  );
  const match = script.match(/edge_secret="([^"]+)"/);
  assert.ok(match, "a disposable API_EDGE_SECRET must be configured");
  assert.ok(
    match[1].length >= 32,
    "the disposable API_EDGE_SECRET must satisfy production configuration",
  );
  assert.ok(
    script.includes('-e "API_EDGE_SECRET=$edge_secret"'),
    "the production API container must receive the configured edge secret",
  );
});


test("sends authenticated trusted-edge headers to protected recovery API routes", () => {
  const secret = "disposable-runtime-recovery-edge-secret-32chars";
  assert.deepEqual(trustedEdgeHeaders({ API_EDGE_SECRET: secret }), {
    "x-triad-edge-key": secret,
    "x-triad-client-ip": "127.0.0.1",
  });
  assert.throws(() => trustedEdgeHeaders({ API_EDGE_SECRET: "" }));
  assert.throws(() => trustedEdgeHeaders({}));
});

test("passes the same disposable edge secret to API and HTTP fixture containers", () => {
  const script = fs.readFileSync(
    path.resolve(__dirname, "../../scripts/acceptance/recovery-runtime.sh"),
    "utf8",
  );
  assert.match(script, /edge_secret="disposable-runtime-recovery-edge-secret-32chars"/);
  assert.equal(
    (script.match(/-e "API_EDGE_SECRET=\$edge_secret"/g) || []).length,
    2,
    "API and fixture containers must receive the same disposable edge secret",
  );
});
