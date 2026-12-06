import prisma from "@core/database/prisma";
import { logger } from "@core/logger/winston";
import {
  HandlerExecutionClaim,
  HandlerExecutionTracker,
} from "@shared/domain/event-bus/event-bus";

export class PrismaOutboxHandlerTracker implements HandlerExecutionTracker {
  async claimExecution(
    eventId: string,
    handlerName: string,
    owner: string,
    leaseSeconds: number,
  ): Promise<HandlerExecutionClaim> {
    const claimed = await prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO outbox_handler_log (
        "outboxEventId", "handlerName", status, "executionOwner", "executionLeaseUntil"
      ) VALUES (
        ${eventId}, ${handlerName}, 'IN_PROGRESS', ${owner},
        NOW() + (${leaseSeconds} || ' seconds')::interval
      )
      ON CONFLICT ("outboxEventId", "handlerName") DO UPDATE
      SET status = 'IN_PROGRESS',
          error = NULL,
          "executionOwner" = EXCLUDED."executionOwner",
          "executionLeaseUntil" = EXCLUDED."executionLeaseUntil",
          "attemptedAt" = NOW()
      WHERE outbox_handler_log.status <> 'SUCCESS'
        AND (
          outbox_handler_log.status <> 'IN_PROGRESS'
          OR outbox_handler_log."executionLeaseUntil" IS NULL
          OR outbox_handler_log."executionLeaseUntil" < NOW()
        )
      RETURNING id
    `;
    if (claimed.length === 1) return "CLAIMED";

    const existing = await prisma.outboxHandlerLog.findUnique({
      where: {
        outboxEventId_handlerName: { outboxEventId: eventId, handlerName },
      },
      select: { status: true },
    });
    return existing?.status === "SUCCESS" ? "SUCCEEDED" : "BUSY";
  }

  async renewExecution(
    eventId: string,
    handlerName: string,
    owner: string,
    leaseSeconds: number,
  ): Promise<boolean> {
    const renewed = await prisma.$executeRaw`
      UPDATE outbox_handler_log
      SET "executionLeaseUntil" = NOW() + (${leaseSeconds} || ' seconds')::interval
      WHERE "outboxEventId" = ${eventId}
        AND "handlerName" = ${handlerName}
        AND status = 'IN_PROGRESS'
        AND "executionOwner" = ${owner}
        AND "executionLeaseUntil" > NOW()
    `;
    return renewed === 1;
  }

  async recordResult(
    eventId: string,
    handlerName: string,
    owner: string,
    result: { success: true } | { success: false; error: string },
  ): Promise<boolean> {
    try {
      const updated = await prisma.outboxHandlerLog.updateMany({
        where: {
          outboxEventId: eventId,
          handlerName,
          status: "IN_PROGRESS",
          executionOwner: owner,
          executionLeaseUntil: { gt: new Date() },
        },
        data: {
          status: result.success ? "SUCCESS" : "FAILED",
          error: result.success ? null : result.error,
          attemptedAt: new Date(),
          executionOwner: null,
          executionLeaseUntil: null,
        },
      });
      return updated.count === 1;
    } catch (error) {
      logger.error("Failed to record outbox handler result", {
        eventId,
        handlerName,
        error,
      });
      throw error;
    }
  }
}
