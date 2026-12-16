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

function createAgentAccessService(
  pauseAfterInitialRead: {
    readCompleted: ReturnType<typeof deferred>;
    releaseRead: ReturnType<typeof deferred>;
  },
) {
  let pauseNextRead = true;
  const userDelegate = new Proxy(prisma.user, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "findUnique") {
        return async (...args: Parameters<typeof target.findUnique>) => {
          const result = await value.apply(target, args);
          if (pauseNextRead) {
            pauseNextRead = false;
            pauseAfterInitialRead.readCompleted.resolve();
            await pauseAfterInitialRead.releaseRead.promise;
          }
          return result;
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const client = new Proxy(prisma, {
    get(target, property) {
      if (property === "user") return userDelegate;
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

describe("Support agent access concurrency (real PostgreSQL)", () => {
  it("does not grant support access when the account is suspended after the initial read", async () => {
    const user = await prisma.user.create({
      data: {
        email: `support-agent-race-${randomUUID()}@example.invalid`,
        password: "unused",
        firstName: "Support",
        lastName: "Race",
        isVerified: true,
      },
    });
    const readCompleted = deferred();
    const releaseRead = deferred();
    const service = createAgentAccessService({
      readCompleted,
      releaseRead,
    });

    try {
      const grantAccess = service.setAgentAccess(user.email, true);
      await readCompleted.promise;

      await prisma.user.update({
        where: { id: user.id },
        data: { isSuspended: true },
      });
      releaseRead.resolve();

      await expect(grantAccess).rejects.toMatchObject({
        code: "APPLICATION.CONFLICT",
      });
      await expect(
        prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
      ).resolves.toMatchObject({
        role: "USER",
        isSuspended: true,
      });
    } finally {
      releaseRead.resolve();
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
  });
});
