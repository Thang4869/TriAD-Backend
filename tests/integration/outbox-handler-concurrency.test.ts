import { describe, expect, it } from "vitest";
import { EventBus } from "@shared/domain/event-bus/event-bus";
import { PrismaOutboxHandlerTracker } from "@core/outbox/outbox-handler-tracker";
import { BaseDomainEvent } from "@shared/domain/events/domain-event";
import prisma from "@core/database/prisma";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

class HandlerClaimEvent extends BaseDomainEvent {
  constructor() {
    super("handler-claim-test", "HandlerClaimConcurrencyTest", {});
  }
}

describe("outbox handler execution concurrency (real DB)", () => {
  it("allows only one worker to execute the same event handler at a time", async () => {
    const eventId = `handler-claim-${Date.now()}`;
    const started = deferred();
    const release = deferred();
    let executions = 0;
    const tracker = new PrismaOutboxHandlerTracker();
    const createBus = () => {
      const bus = new EventBus();
      bus.subscribe(
        "HandlerClaimConcurrencyTest",
        "single-handler",
        async () => {
          executions += 1;
          started.resolve();
          await release.promise;
        },
      );
      return bus;
    };

    await prisma.outboxEvent.create({
      data: {
        id: eventId,
        eventName: "HandlerClaimConcurrencyTest",
        aggregateId: eventId,
        payload: {},
        occurredAt: new Date(),
      },
    });

    try {
      const first = createBus().publish(new HandlerClaimEvent(), {
        eventId,
        tracker,
      });
      await started.promise;
      const second = await createBus().publish(new HandlerClaimEvent(), {
        eventId,
        tracker,
      });
      expect(second).toEqual({
        success: false,
        failedHandlers: ["single-handler"],
      });
      expect(executions).toBe(1);
      release.resolve();
      await first;
      expect(executions).toBe(1);
      await expect(
        prisma.outboxHandlerLog.findUnique({
          where: {
            outboxEventId_handlerName: {
              outboxEventId: eventId,
              handlerName: "single-handler",
            },
          },
        }),
      ).resolves.toMatchObject({ status: "SUCCESS", executionOwner: null });
    } finally {
      release.resolve();
      await prisma.outboxEvent.deleteMany({ where: { id: eventId } });
    }
  });

  it("recovers an expired handler lease and rejects the stale owner's result", async () => {
    const eventId = `handler-lease-recovery-${Date.now()}`;
    const tracker = new PrismaOutboxHandlerTracker();
    await prisma.outboxEvent.create({
      data: {
        id: eventId,
        eventName: "HandlerLeaseRecoveryTest",
        aggregateId: eventId,
        payload: {},
        occurredAt: new Date(),
      },
    });

    try {
      await expect(
        tracker.claimExecution(eventId, "recovery-handler", "owner-old", 60),
      ).resolves.toBe("CLAIMED");

      await prisma.$executeRaw`
        UPDATE outbox_handler_log
        SET "executionLeaseUntil" = NOW() - INTERVAL '1 second'
        WHERE "outboxEventId" = ${eventId}
          AND "handlerName" = 'recovery-handler'
      `;

      await expect(
        tracker.claimExecution(eventId, "recovery-handler", "owner-new", 60),
      ).resolves.toBe("CLAIMED");
      await expect(
        tracker.recordResult(eventId, "recovery-handler", "owner-old", {
          success: true,
        }),
      ).resolves.toBe(false);
      await expect(
        tracker.recordResult(eventId, "recovery-handler", "owner-new", {
          success: true,
        }),
      ).resolves.toBe(true);
      await expect(
        prisma.outboxHandlerLog.findUnique({
          where: {
            outboxEventId_handlerName: {
              outboxEventId: eventId,
              handlerName: "recovery-handler",
            },
          },
        }),
      ).resolves.toMatchObject({ status: "SUCCESS", executionOwner: null });
    } finally {
      await prisma.outboxEvent.deleteMany({ where: { id: eventId } });
    }
  });
});
