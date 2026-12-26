"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  validateStagingEnvironment,
  ScopedPrismaOutboxRelayStore,
  cleanupProbeRedisResources,
  createCleanupFailureError,
} = require("../../scripts/acceptance/staging-outbox-recovery.cjs");

function environment(overrides = {}) {
  return {
    STAGING_RECOVERY_ENABLED: "true",
    STAGING_RECOVERY_TARGET: "triad-api-staging",
    STAGING_RECOVERY_REDIS_RESOURCE: "triad-redis-staging",
    STAGING_RECOVERY_CONFIRMATION: "I_APPROVE_DISPOSABLE_TRIAD_STAGING_FIXTURES",
    DATABASE_URL: "postgresql://fixture:fixture@ep-triad-staging.example.net:5432/triad_staging?sslmode=require",
    REDIS_URL: "rediss://fixture:fixture@redis-triad-staging.example.net:6379",
    STAGING_RECOVERY_DATABASE_HOST: "ep-triad-staging.example.net",
    STAGING_RECOVERY_DATABASE_NAME: "triad_staging",
    STAGING_RECOVERY_REDIS_HOST: "redis-triad-staging.example.net",
    ...overrides,
  };
}

test("accepts only an explicitly approved staging target and exact remote hosts", () => {
  assert.deepEqual(validateStagingEnvironment(environment()), {
    databaseHost: "ep-triad-staging.example.net",
    databaseName: "triad_staging",
    redisHost: "redis-triad-staging.example.net",
  });
});

test("refuses missing opt-in or disposable-fixture confirmation", () => {
  assert.throws(() => validateStagingEnvironment(environment({
    STAGING_RECOVERY_ENABLED: "false",
  })), /STAGING_RECOVERY_ENABLED/);
  assert.throws(() => validateStagingEnvironment(environment({
    STAGING_RECOVERY_CONFIRMATION: "",
  })), /confirmation/);
});

test("refuses a different service or Redis resource", () => {
  assert.throws(() => validateStagingEnvironment(environment({
    STAGING_RECOVERY_TARGET: "triad-api-production",
  })), /target/);
  assert.throws(() => validateStagingEnvironment(environment({
    STAGING_RECOVERY_REDIS_RESOURCE: "triad-redis-production",
  })), /Redis resource/);
});

test("refuses a database or Redis host outside the explicit allowlist", () => {
  assert.throws(() => validateStagingEnvironment(environment({
    DATABASE_URL: "postgresql://fixture:fixture@prod-db.example.net:5432/triad_staging",
  })), /PostgreSQL host/);
  assert.throws(() => validateStagingEnvironment(environment({
    REDIS_URL: "rediss://fixture:fixture@prod-redis.example.net:6379",
  })), /Redis host/);
});

test("refuses local databases and databases without a staging name", () => {
  assert.throws(() => validateStagingEnvironment(environment({
    DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:5432/triad_staging",
    STAGING_RECOVERY_DATABASE_HOST: "127.0.0.1",
  })), /remote staging PostgreSQL/);
  assert.throws(() => validateStagingEnvironment(environment({
    DATABASE_URL: "postgresql://fixture:fixture@ep-triad-staging.example.net:5432/production",
    STAGING_RECOVERY_DATABASE_NAME: "production",
  })), /does not identify staging/);
});


test("requires explicit staging connection secrets and allowlist variables", () => {
  assert.throws(() => validateStagingEnvironment(environment({
    DATABASE_URL: "",
  })), /DATABASE_URL staging secret/);
  assert.throws(() => validateStagingEnvironment(environment({
    STAGING_RECOVERY_REDIS_HOST: "",
  })), /Approved Redis host/);
});

test("rejects non-PostgreSQL and non-Redis connection schemes", () => {
  assert.throws(() => validateStagingEnvironment(environment({
    DATABASE_URL: "https://ep-triad-staging.example.net/triad_staging",
  })), /PostgreSQL connection URL/);
  assert.throws(() => validateStagingEnvironment(environment({
    REDIS_URL: "https://redis-triad-staging.example.net",
  })), /Redis connection URL/);
});

test("cleans only the run-scoped BullMQ queue and exact attempt keys", async () => {
  const calls = [];
  const queue = {
    async obliterate(options) {
      calls.push(["obliterate", options]);
    },
  };
  const connection = {
    async del(...keys) {
      calls.push(["del", ...keys]);
      return keys.length;
    },
    async keys() {
      throw new Error("Broad Redis key scans are forbidden");
    },
  };

  await cleanupProbeRedisResources(queue, connection, [
    "triad:staging-recovery:run-123:attempts:job-1",
    "triad:staging-recovery:run-123:attempts:job-2",
  ]);

  assert.deepEqual(calls, [
    ["obliterate", { force: true }],
    ["del",
      "triad:staging-recovery:run-123:attempts:job-1",
      "triad:staging-recovery:run-123:attempts:job-2",
    ],
  ]);
});

test("does not issue a Redis delete when there are no attempt keys", async () => {
  let deleteCalled = false;
  const queue = { async obliterate() {} };
  const connection = {
    async del() {
      deleteCalled = true;
    },
  };

  await cleanupProbeRedisResources(queue, connection, []);
  assert.equal(deleteCalled, false);
});

test("reports cleanup failures instead of silently ignoring them", async () => {
  const queue = {
    async obliterate() {
      throw new Error("queue cleanup failed");
    },
  };
  const connection = { async del() { return 1; } };

  await assert.rejects(
    cleanupProbeRedisResources(queue, connection, []),
    /Failed to clean up run-scoped staging Redis resources/,
  );
});


test("refuses to update an Outbox row outside the run-scoped fixture IDs", async () => {
  let updateCalled = false;
  const store = new ScopedPrismaOutboxRelayStore({
    outboxEvent: {
      async updateMany() {
        updateCalled = true;
        return { count: 1 };
      },
    },
  }, ["fixture-event-1"]);

  assert.equal(await store.updateClaimed("unrelated-event", "probe-owner", {
    publishedAt: new Date(),
  }), false);
  assert.equal(updateCalled, false);
});

test("updates only an Outbox row included in the run-scoped fixture IDs", async () => {
  let updateWhere;
  const store = new ScopedPrismaOutboxRelayStore({
    outboxEvent: {
      async updateMany(args) {
        updateWhere = args.where;
        return { count: 1 };
      },
    },
  }, ["fixture-event-1"]);

  assert.equal(await store.updateClaimed("fixture-event-1", "probe-owner", {
    publishedAt: new Date(),
  }), true);
  assert.equal(updateWhere.id, "fixture-event-1");
});

test("includes run ID and exact cleanup scope in cleanup failure diagnostics", () => {
  const error = createCleanupFailureError(
    "run-123",
    ["event-1", "event-2"],
    "triad-staging-recovery-run-123",
  );

  assert.match(error.message, /runId=run-123/);
  assert.match(error.message, /eventIds=event-1,event-2/);
  assert.match(error.message, /queueName=triad-staging-recovery-run-123/);
  assert.match(error.message, /Refusing to report PASS/);
});
