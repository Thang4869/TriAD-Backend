import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import prisma from "@core/database/prisma";
import { SupportService } from "@modules/support/support.service";
import { PrismaSupportRepository } from "@modules/support/infrastructure/repositories/prisma-support.repository";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = () => res();
  });
  return { promise, resolve };
}

async function createRecoveryFixture() {
  const suffix = randomUUID();
  const user = await prisma.user.create({
    data: {
      email: `account-recovery-race-${suffix}@example.invalid`,
      password: "unused",
      firstName: "Recovery",
      lastName: "Test",
      isVerified: true,
      deletedAt: new Date(),
      isSuspended: true,
    },
  });
  const ticket = await prisma.supportTicket.create({
    data: {
      id: `account-recovery-race-${suffix}`,
      ticketNumber: `SUP-RECOVERY-${suffix}`,
      requesterName: "Recovery Test",
      requesterEmail: user.email,
      type: "ACCOUNT_RECOVERY",
      subject: "Restore deleted account",
      description: "Integration test for revoked recovery approval.",
      relatedEmail: user.email,
      accessTokenHash: "test-hash",
      status: "APPROVED",
    },
  });
  return { user, ticket };
}

function createRestoreService(
  pauseAfterInitialRead?: {
    readCompleted: ReturnType<typeof deferred>;
    releaseRead: ReturnType<typeof deferred>;
  },
) {
  let pauseNextRead = Boolean(pauseAfterInitialRead);
  const ticketDelegate = new Proxy(prisma.supportTicket, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "findUnique") {
        return async (...args: Parameters<typeof target.findUnique>) => {
          const result = await value.apply(target, args);
          if (pauseNextRead) {
            pauseNextRead = false;
            pauseAfterInitialRead!.readCompleted.resolve();
            await pauseAfterInitialRead!.releaseRead.promise;
          }
          return result;
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const client = new Proxy(prisma, {
    get(target, property) {
      if (property === "supportTicket") return ticketDelegate;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const emailService = {
    sendSupportTicketCreated: vi.fn().mockResolvedValue(undefined),
    sendSupportTicketReply: vi.fn().mockResolvedValue(undefined),
  };
  return new SupportService(new PrismaSupportRepository(client), emailService);
}

describe("Support account recovery concurrency (real PostgreSQL)", () => {
  it("does not restore an account when an administrator revokes approval after the initial read", async () => {
    const { user, ticket } = await createRecoveryFixture();
    const readCompleted = deferred();
    const releaseRead = deferred();
    const restoreService = createRestoreService({
      readCompleted,
      releaseRead,
    });
    const statusService = createRestoreService();

    try {
      const restore = restoreService.restoreAccount(ticket.id);
      await readCompleted.promise;

      await expect(
        statusService.updateStatus(ticket.id, "REJECTED"),
      ).resolves.toMatchObject({ status: "REJECTED" });
      releaseRead.resolve();

      await expect(restore).rejects.toMatchObject({
        code: "APPLICATION.CONFLICT",
      });
      await expect(
        prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
      ).resolves.toMatchObject({
        deletedAt: expect.any(Date),
        isSuspended: true,
      });
      await expect(
        prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } }),
      ).resolves.toMatchObject({ status: "REJECTED" });
    } finally {
      releaseRead.resolve();
      await prisma.supportTicket.deleteMany({ where: { id: ticket.id } });
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
  });
});
