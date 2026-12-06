import { describe, it, expect, vi, beforeEach } from "vitest";
import { PrismaOutboxHandlerTracker } from "@core/outbox/outbox-handler-tracker";
import prisma from "@core/database/prisma";
import { logger } from "@core/logger/winston";

vi.mock("@core/database/prisma", () => ({
  default: {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    outboxHandlerLog: { findUnique: vi.fn(), updateMany: vi.fn() },
  },
}));
vi.mock("@core/logger/winston", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const mockedPrisma = prisma as unknown as {
  $queryRaw: ReturnType<typeof vi.fn>;
  $executeRaw: ReturnType<typeof vi.fn>;
  outboxHandlerLog: {
    findUnique: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
};
const tracker = new PrismaOutboxHandlerTracker();

describe("PrismaOutboxHandlerTracker", () => {
  beforeEach(() => vi.clearAllMocks());

  it("atomically claims a handler execution using the event/handler key", async () => {
    mockedPrisma.$queryRaw.mockResolvedValue([{ id: "log-1" }]);
    await expect(
      tracker.claimExecution("evt-1", "Handler", "owner-a", 60),
    ).resolves.toBe("CLAIMED");
    expect(mockedPrisma.$queryRaw).toHaveBeenCalledOnce();
  });

  it("returns BUSY when another worker owns the active execution", async () => {
    mockedPrisma.$queryRaw.mockResolvedValue([]);
    mockedPrisma.outboxHandlerLog.findUnique.mockResolvedValue({
      status: "IN_PROGRESS",
    });
    await expect(
      tracker.claimExecution("evt-1", "Handler", "owner-b", 60),
    ).resolves.toBe("BUSY");
  });

  it("renews only the current owner's active lease", async () => {
    mockedPrisma.$executeRaw.mockResolvedValue(1);
    await expect(
      tracker.renewExecution("evt-1", "Handler", "owner-a", 60),
    ).resolves.toBe(true);
    mockedPrisma.$executeRaw.mockResolvedValue(0);
    await expect(
      tracker.renewExecution("evt-1", "Handler", "owner-b", 60),
    ).resolves.toBe(false);
  });

  it("records SUCCESS conditionally and clears the execution lease", async () => {
    mockedPrisma.outboxHandlerLog.updateMany.mockResolvedValue({ count: 1 });
    await expect(
      tracker.recordResult("evt-1", "Handler", "owner-a", { success: true }),
    ).resolves.toBe(true);
    expect(mockedPrisma.outboxHandlerLog.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "IN_PROGRESS",
          executionOwner: "owner-a",
        }),
        data: expect.objectContaining({
          status: "SUCCESS",
          executionOwner: null,
          executionLeaseUntil: null,
        }),
      }),
    );
  });

  it("does not let a stale owner overwrite the current result", async () => {
    mockedPrisma.outboxHandlerLog.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      tracker.recordResult("evt-1", "Handler", "stale-owner", {
        success: false,
        error: "late failure",
      }),
    ).resolves.toBe(false);
  });

  it("logs and rethrows persistence errors", async () => {
    mockedPrisma.outboxHandlerLog.updateMany.mockRejectedValue(
      new Error("db down"),
    );
    await expect(
      tracker.recordResult("evt-1", "Handler", "owner-a", { success: true }),
    ).rejects.toThrow("db down");
    expect(logger.error).toHaveBeenCalledWith(
      "Failed to record outbox handler result",
      expect.objectContaining({ eventId: "evt-1", handlerName: "Handler" }),
    );
  });
});
