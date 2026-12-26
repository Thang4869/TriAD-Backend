"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateStagingEnvironment } = require("../../scripts/acceptance/staging-outbox-recovery.cjs");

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
