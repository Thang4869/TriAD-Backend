"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const Redis = require("ioredis");
const { Queue, QueueEvents, Worker } = require("bullmq");

const TARGET_SERVICE = "triad-api-staging";
const TARGET_REDIS_RESOURCE = "triad-redis-staging";
const EVENT_NAME = "StagingRecoveryProbe";

function validateStagingEnvironment(environment = process.env) {
  assert.ok(environment.DATABASE_URL, "DATABASE_URL staging secret is required");
  assert.ok(environment.REDIS_URL, "REDIS_URL staging secret is required");
  assert.ok(environment.STAGING_RECOVERY_DATABASE_HOST, "Approved PostgreSQL host variable is required");
  assert.ok(environment.STAGING_RECOVERY_DATABASE_NAME, "Approved PostgreSQL database variable is required");
  assert.ok(environment.STAGING_RECOVERY_REDIS_HOST, "Approved Redis host variable is required");
  assert.equal(environment.STAGING_RECOVERY_ENABLED, "true",
    "Set STAGING_RECOVERY_ENABLED=true only for an approved staging drill");
  assert.equal(environment.STAGING_RECOVERY_TARGET, TARGET_SERVICE,
    "The target must be the TriAD staging API service");
  assert.equal(environment.STAGING_RECOVERY_REDIS_RESOURCE, TARGET_REDIS_RESOURCE,
    "The Redis resource must be triad-redis-staging");
  assert.equal(environment.STAGING_RECOVERY_CONFIRMATION,
    "I_APPROVE_DISPOSABLE_TRIAD_STAGING_FIXTURES",
    "Explicit disposable-staging confirmation is required");

  const databaseUrl = new URL(environment.DATABASE_URL);
  const redisUrl = new URL(environment.REDIS_URL);
  const databaseName = databaseUrl.pathname.slice(1);

  assert.ok(["postgres:", "postgresql:"].includes(databaseUrl.protocol),
    "A PostgreSQL connection URL is required");
  assert.ok(databaseUrl.hostname && !["localhost", "127.0.0.1", "::1"].includes(databaseUrl.hostname),
  "A remote staging PostgreSQL host is required");
  assert.equal(databaseUrl.hostname, environment.STAGING_RECOVERY_DATABASE_HOST,
    "PostgreSQL host does not match the explicitly approved staging host");
  assert.equal(databaseName, environment.STAGING_RECOVERY_DATABASE_NAME,
    "PostgreSQL database does not match the explicitly approved staging database");
  assert.match(databaseName, /staging/i,
    "Refusing a database whose name does not identify staging");

  assert.ok(["redis:", "rediss:"].includes(redisUrl.protocol),
    "A Redis connection URL is required");
  assert.ok(redisUrl.hostname && !["localhost", "127.0.0.1", "::1"].includes(redisUrl.hostname),
  "A remote staging Redis host is required");
  assert.equal(redisUrl.hostname, environment.STAGING_RECOVERY_REDIS_HOST,
    "Redis host does not match the explicitly approved staging host");

  return { databaseHost: databaseUrl.hostname, databaseName, redisHost: redisUrl.hostname };
}

class ScopedPrismaOutboxRelayStore {
  constructor(prisma, eventIds) {
    this.prisma = prisma;
    this.eventIds = [...eventIds];
  }

  async claimBatch(owner, _batchSize, maxAttempts, leaseSeconds) {
    const rows = await this.prisma.$queryRaw`
      WITH candidates AS (
        SELECT id
        FROM outbox_events
        WHERE id IN (${require("@prisma/client").Prisma.join(this.eventIds)})
          AND "publishedAt" IS NULL
          AND "deadLetteredAt" IS NULL
          AND attempts < ${maxAttempts}
          AND ("leaseUntil" IS NULL OR "leaseUntil" < NOW())
        ORDER BY "occurredAt" ASC
        LIMIT ${this.eventIds.length}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE outbox_events AS events
      SET "lockedAt" = NOW(),
          "lockOwner" = ${owner},
          "leaseUntil" = NOW() + (${leaseSeconds} || ' seconds')::interval
      FROM candidates
      WHERE events.id = candidates.id
      RETURNING events.id, events."eventName", events."aggregateId",
        events.payload, events.attempts, events."occurredAt"
    `;
    return rows;
  }

  async updateClaimed(id, owner, data) {
    if (!this.eventIds.includes(id)) return false;
    const result = await this.prisma.outboxEvent.updateMany({
      where: { id, lockOwner: owner, publishedAt: null, deadLetteredAt: null,
        leaseUntil: { gt: new Date() } },
      data,
    });
    return result.count === 1;
  }

  async renewClaims(owner, ids, leaseSeconds) {
    const scopedIds = ids.filter((id) => this.eventIds.includes(id));
    if (scopedIds.length === 0) return [];
    const { Prisma } = require("@prisma/client");
    const rows = await this.prisma.$queryRaw`
      UPDATE outbox_events
      SET "lockedAt" = NOW(),
          "leaseUntil" = NOW() + (${leaseSeconds} || ' seconds')::interval
      WHERE id IN (${Prisma.join(scopedIds)})
        AND "lockOwner" = ${owner}
        AND "publishedAt" IS NULL
        AND "deadLetteredAt" IS NULL
        AND "leaseUntil" > NOW()
      RETURNING id
    `;
    return rows.map((row) => row.id);
  }

  async getObservabilitySnapshot() {
    const [row] = await this.prisma.$queryRaw`
      SELECT MIN("occurredAt") FILTER (
        WHERE "publishedAt" IS NULL AND "deadLetteredAt" IS NULL
      ) AS "oldestPendingOccurredAt",
      COUNT(*) FILTER (
        WHERE "publishedAt" IS NULL AND "deadLetteredAt" IS NOT NULL
      )::int AS "deadLetteredCount"
      FROM outbox_events
    `;
    return {
      oldestPendingOccurredAt: row?.oldestPendingOccurredAt ?? null,
      deadLetteredCount: row?.deadLetteredCount ?? 0,
    };
  }
}

async function cleanupProbeRedisResources(queue, workerConnection, attemptKeys) {
  const cleanupResults = await Promise.allSettled([
    queue.obliterate({ force: true }),
    ...(attemptKeys.length > 0 ? [workerConnection.del(...attemptKeys)] : []),
  ]);
  const failures = cleanupResults
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason);
  if (failures.length > 0) {
    throw new AggregateError(failures, "Failed to clean up run-scoped staging Redis resources");
  }
}

async function waitForCompletedJob(job, queue, queueEvents) {
  await job.waitUntilFinished(queueEvents, 45_000);
  const completedJob = await queue.getJob(job.id);
  const attemptsMade = completedJob?.attemptsMade ?? 0;
  assert.ok(attemptsMade >= 1,
    "The real BullMQ worker must demonstrate at least one failed attempt and retry");
  return attemptsMade;
}

function createCleanupFailureError(runId, eventIds, queueName) {
  return new Error(
    `Staging recovery probe cleanup was incomplete (runId=${runId}, queueName=${queueName}, eventIds=${eventIds.join(",")}); inspect only these fixture IDs and the run-scoped queue before manual cleanup. Refusing to report PASS.`,
  );
}

async function run() {
  const target = validateStagingEnvironment();
  const runId = crypto.randomUUID();
  const eventIds = [crypto.randomUUID(), crypto.randomUUID()];
  const queueName = `triad-staging-recovery-${runId}`;
  const cleanupContext = `runId=${runId} queueName=${queueName} eventIds=${eventIds.join(",")}`;
  process.stderr.write(`Staging recovery probe started: ${cleanupContext}\\n`);
  const redisOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    connectTimeout: 10_000,
    retryStrategy: (attempt) => attempt > 10 ? null : Math.min(attempt * 500, 5_000),
  };
  // Use the same Prisma singleton as the production Outbox tracker and maintenance store.
  const prisma = require("../../dist/core/database/prisma").default;
  const queueConnection = new Redis(process.env.REDIS_URL, redisOptions);
  const workerConnection = new Redis(process.env.REDIS_URL, redisOptions);
  const eventsConnection = new Redis(process.env.REDIS_URL, redisOptions);
  const queue = new Queue(queueName, { connection: queueConnection });
  const queueEvents = new QueueEvents(queueName, { connection: eventsConnection });
  const attemptsKeyPrefix = `triad:staging-recovery:${runId}:attempts:`;
  const jobIds = eventIds.map((_, index) => `triad-recovery-${runId}-${index}`);
  let worker;
  let relay;
  let evidence;
  let cleanupFailed = false;

  try {
    await Promise.all([queue.waitUntilReady(), queueEvents.waitUntilReady()]);
    worker = new Worker(queueName, async (job) => {
      const key = attemptsKeyPrefix + job.id;
      const attempts = await workerConnection.incr(key);
      if (attempts === 1) throw new Error("Synthetic first-attempt retry probe");
      return { runId, jobId: job.id, attempts };
    }, {
      connection: workerConnection,
      concurrency: 1,
    });
    await worker.waitUntilReady();

    const occurredAt = new Date();
    const eventRows = eventIds.map((id, index) => ({
      id,
      eventName: EVENT_NAME,
      aggregateId: `${runId}-${index}`,
      occurredAt,
      payload: {
        schemaVersion: 1,
        eventName: EVENT_NAME,
        aggregateId: `${runId}-${index}`,
        occurredAt: occurredAt.toISOString(),
        metadata: { runId, probe: true },
      },
      ...(index === 1 ? {
        attempts: 10,
        deadLetteredAt: occurredAt,
        lastError: "Synthetic staging dead-letter replay probe",
      } : {}),
    }));
    await prisma.outboxEvent.createMany({ data: eventRows });

    const { OutboxMaintenanceService } = require("../../dist/core/outbox/outbox-maintenance.service");
    const { PrismaOutboxMaintenanceStore } = require("../../dist/core/outbox/prisma-outbox-maintenance.store");
    const replay = await new OutboxMaintenanceService(
      new PrismaOutboxMaintenanceStore(),
    ).replayDeadLetters([eventIds[1]]);
    assert.deepEqual(replay.replayedIds, [eventIds[1]]);

    const { OutboxRelay } = require("../../dist/core/outbox/outbox-relay");
    const { PrismaOutboxHandlerTracker } = require("../../dist/core/outbox/outbox-handler-tracker");
    const { EventBus } = require("../../dist/shared/domain/event-bus/event-bus");
    const eventBus = new EventBus();
    eventBus.subscribe(EVENT_NAME, "StagingRecoveryBullMqProbeHandler", async (event) => {
      await queue.add("recovery-probe", { runId: event.aggregateId }, {
        jobId: `triad-recovery-${event.aggregateId}`,
        attempts: 3,
        backoff: { type: "exponential", delay: 250 },
        removeOnComplete: false,
        removeOnFail: false,
      });
    });

    relay = new OutboxRelay(
      new ScopedPrismaOutboxRelayStore(prisma, eventIds),
      new PrismaOutboxHandlerTracker(),
      eventBus,
      { batchSize: 2, leaseDurationSeconds: 30, heartbeatIntervalMs: 5_000 },
    );
    await relay.pollOnce();

    const rows = await prisma.outboxEvent.findMany({
      where: { id: { in: eventIds } },
      select: { id: true, publishedAt: true, deadLetteredAt: true, attempts: true },
    });
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.publishedAt instanceof Date),
      "Both pending and replayed events must be published by the production relay");
    assert.ok(rows.every((row) => row.deadLetteredAt === null));

    const expectedJobIds = eventRows.map((row) => `triad-recovery-${row.aggregateId}`);
    assert.deepEqual(expectedJobIds, jobIds, "BullMQ job IDs must remain stable and run-scoped");
    const jobs = await Promise.all(jobIds.map((id) => queue.getJob(id)));
    assert.ok(jobs.every(Boolean), "Exactly one stable BullMQ job must exist per event");
    const retryCounts = await Promise.all(jobs.map((job) => waitForCompletedJob(job, queue, queueEvents)));

    await relay.pollOnce();
    const jobCounts = await queue.getJobCounts("waiting", "active", "completed", "failed", "delayed");
    assert.equal(jobCounts.completed, 2);
    assert.equal(jobCounts.waiting + jobCounts.active + jobCounts.failed + jobCounts.delayed, 0);

    const handlerLogs = await prisma.outboxHandlerLog.findMany({
      where: { outboxEventId: { in: eventIds }, handlerName: "StagingRecoveryBullMqProbeHandler" },
      select: { outboxEventId: true, status: true },
    });
    assert.equal(handlerLogs.length, 2);
    assert.ok(handlerLogs.every((log) => log.status === "SUCCESS"));

    evidence = {
      status: "PASS",
      target: TARGET_SERVICE,
      redisResource: TARGET_REDIS_RESOURCE,
      databaseHost: target.databaseHost,
      databaseName: target.databaseName,
      redisHost: target.redisHost,
      runId,
      eventIds,
      queueName,
      jobIds,
      bullMqAttemptsMade: retryCounts,
      jobCounts,
      handlerLogs,
      commitSha: process.env.GITHUB_SHA || process.env.STAGING_RECOVERY_COMMIT_SHA || "not-provided",
      limitations: [
        "Uses a run-scoped synthetic event and queue; it does not exercise production email handlers or SMTP.",
        "The relay starts after the event is persisted; this is restart/replay coverage, not an OS-level SIGKILL test.",
        "A prior staging Redis interruption is separate evidence; this script does not suspend Redis.",
      ],
    };
  } finally {
    try {
      if (relay) await relay.stop();
    } catch (error) {
      cleanupFailed = true;
      process.stderr.write(`Outbox relay shutdown failed: ${error.stack || error}\n`);
    }
    try {
      if (worker) await worker.close();
    } catch (error) {
      cleanupFailed = true;
      process.stderr.write(`BullMQ worker shutdown failed: ${error.stack || error}\n`);
    }
    try {
      await queueEvents.close();
    } catch (error) {
      cleanupFailed = true;
      process.stderr.write(`BullMQ QueueEvents shutdown failed: ${error.stack || error}\n`);
    }
    try {
      await prisma.outboxEvent.deleteMany({
        where: {
          id: { in: eventIds },
          eventName: EVENT_NAME,
          aggregateId: { in: eventIds.map((_, index) => `${runId}-${index}`) },
        },
      });
    } catch (error) {
      cleanupFailed = true;
      process.stderr.write(`Staging fixture cleanup failed: ${error.stack || error}\n`);
    }
    try {
      await cleanupProbeRedisResources(
        queue,
        workerConnection,
        jobIds.map((jobId) => attemptsKeyPrefix + jobId),
      );
    } catch (error) {
      cleanupFailed = true;
      process.stderr.write(`Staging Redis cleanup failed: ${error.stack || error}\n`);
    }
    const closeResults = await Promise.allSettled([
      queue.close(),
      queueConnection.quit(),
      workerConnection.quit(),
      eventsConnection.quit(),
      prisma.$disconnect(),
    ]);
    for (const result of closeResults) {
      if (result.status === "rejected") {
        cleanupFailed = true;
        process.stderr.write(`Staging resource shutdown failed: ${result.reason.stack || result.reason}\n`);
      }
    }
    if (cleanupFailed) {
      throw createCleanupFailureError(runId, eventIds, queueName);
    }
  }
  process.stdout.write(JSON.stringify(evidence, null, 2) + "\n");
}

if (require.main === module) {
  run().catch((error) => {
    process.stderr.write("Staging Outbox recovery acceptance failed: " +
      (error.stack || error) + "\n");
    process.exitCode = 1;
  });
}

module.exports = {
  validateStagingEnvironment,
  ScopedPrismaOutboxRelayStore,
  cleanupProbeRedisResources,
  createCleanupFailureError,
};
