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
async function createTicket(status: "OPEN" | "RESOLVED" = "RESOLVED") {
  const suffix = randomUUID();
  const staffUser = await prisma.user.create({
    data: {
      email: `support-archive-race-${suffix}@example.invalid`,
      password: "unused",
      firstName: "Support",
      lastName: "Agent",
      isVerified: true,
    },
  });
  const ticket = await prisma.supportTicket.create({
    data: {
      id: `support-archive-race-${suffix}`,
      ticketNumber: `SUP-RACE-${randomUUID()}`,
      requesterName: "Archive Race Test",
      requesterEmail: "archive-race@example.invalid",
      type: "OTHER",
      subject: "Archive concurrency",
      description: "Integration test fixture",
      accessTokenHash: "test-hash",
      status,
    },
  });
  return { ticket, staffUser };
}

function createService(options?: {
  pauseAfterInitialRead?: {
    readCompleted: ReturnType<typeof deferred>;
    releaseRead: ReturnType<typeof deferred>;
  };
  email?: (messageId: string) => Promise<void>;
}) {
  let pauseNextRead = Boolean(options?.pauseAfterInitialRead);
  const delegate = new Proxy(prisma.supportTicket, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "findUnique") {
        return async (...args: Parameters<typeof target.findUnique>) => {
          const result = await value.apply(target, args);
          if (pauseNextRead) {
            pauseNextRead = false;
            options!.pauseAfterInitialRead!.readCompleted.resolve();
            await options!.pauseAfterInitialRead!.releaseRead.promise;
          }
          return result;
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const client = new Proxy(prisma, {
    get(target, property) {
      if (property === "supportTicket") return delegate;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const emailService = {
    sendSupportTicketCreated: vi.fn().mockResolvedValue(undefined),
    sendSupportTicketReply: vi.fn(
      async (_recipient, _ticket, _reply, messageId) => {
        await options?.email?.(messageId);
      },
    ),
  };
  return new SupportService(new PrismaSupportRepository(client), emailService);
}

async function archiveTicket(id: string) {
  return prisma.supportTicket.updateMany({
    where: {
      id,
      status: { in: ["RESOLVED", "CLOSED", "REJECTED"] },
      archivedAt: null,
    },
    data: { archivedAt: new Date() },
  });
}

describe("Support archive concurrency (real PostgreSQL)", () => {
  it("does not let a stale restore undo a subsequent archive", async () => {
    const { ticket, staffUser } = await createTicket();
    const originalArchive = new Date("2026-12-19T10:00:00.000Z");
    await prisma.supportTicket.update({
      where: { id: ticket.id },
      data: { archivedAt: originalArchive },
    });
    const readCompleted = deferred();
    const releaseRead = deferred();
    const staleRestore = createService({
      pauseAfterInitialRead: { readCompleted, releaseRead },
    });
    const currentRestore = createService();

    try {
      const pendingRestore = staleRestore.restoreArchivedTicket(ticket.id);
      await readCompleted.promise;

      await expect(
        currentRestore.restoreArchivedTicket(ticket.id),
      ).resolves.toMatchObject({ archivedAt: null });
      const rearchivedAt = new Date("2026-12-19T10:01:00.000Z");
      await prisma.supportTicket.update({
        where: { id: ticket.id },
        data: { archivedAt: rearchivedAt },
      });

      releaseRead.resolve();
      await expect(pendingRestore).rejects.toMatchObject({
        code: "APPLICATION.CONFLICT",
      });
      await expect(
        prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } }),
      ).resolves.toMatchObject({
        archivedAt: rearchivedAt,
      });
    } finally {
      releaseRead.resolve();
      await prisma.supportTicket.deleteMany({ where: { id: ticket.id } });
      await prisma.user.deleteMany({ where: { id: staffUser.id } });
    }
  });

  it("does not archive a ticket when its status changes after the initial archive read", async () => {
    const { ticket, staffUser } = await createTicket();
    const readCompleted = deferred();
    const releaseRead = deferred();
    const archiveService = createService({
      pauseAfterInitialRead: { readCompleted, releaseRead },
    });
    const statusService = createService();

    try {
      const archive = archiveService.archiveTicket(ticket.id);
      await readCompleted.promise;

      await expect(
        statusService.updateStatus(ticket.id, "OPEN"),
      ).resolves.toMatchObject({ status: "OPEN" });
      releaseRead.resolve();

      await expect(archive).rejects.toMatchObject({
        code: "APPLICATION.CONFLICT",
      });
      await expect(
        prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } }),
      ).resolves.toMatchObject({
        status: "OPEN",
        archivedAt: null,
      });
    } finally {
      releaseRead.resolve();
      await prisma.supportTicket.deleteMany({ where: { id: ticket.id } });
      await prisma.user.deleteMany({ where: { id: staffUser.id } });
    }
  });

  it("rejects a staff reply when bulk archive wins after the initial read", async () => {
    const { ticket, staffUser } = await createTicket();
    const readCompleted = deferred();
    const releaseRead = deferred();
    const service = createService({
      pauseAfterInitialRead: { readCompleted, releaseRead },
    });

    try {
      const reply = service.staffReply(
        ticket.id,
        staffUser.id,
        "Support Agent",
        "Reply",
        false,
      );
      await readCompleted.promise;
      await expect(archiveTicket(ticket.id)).resolves.toMatchObject({
        count: 1,
      });
      releaseRead.resolve();

      await expect(reply).rejects.toMatchObject({
        code: "APPLICATION.CONFLICT",
      });
      await expect(
        prisma.supportTicketMessage.count({ where: { ticketId: ticket.id } }),
      ).resolves.toBe(0);
    } finally {
      releaseRead.resolve();
      await prisma.supportTicket.deleteMany({ where: { id: ticket.id } });
      await prisma.user.deleteMany({ where: { id: staffUser.id } });
    }
  });

  it("does not change ticket status when bulk archive wins after the initial read", async () => {
    const { ticket, staffUser } = await createTicket();
    const readCompleted = deferred();
    const releaseRead = deferred();
    const service = createService({
      pauseAfterInitialRead: { readCompleted, releaseRead },
    });

    try {
      const update = service.updateStatus(ticket.id, "OPEN");
      await readCompleted.promise;
      await expect(archiveTicket(ticket.id)).resolves.toMatchObject({
        count: 1,
      });
      releaseRead.resolve();

      await expect(update).rejects.toMatchObject({
        code: "APPLICATION.CONFLICT",
      });
      await expect(
        prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } }),
      ).resolves.toMatchObject({
        status: "RESOLVED",
        archivedAt: expect.any(Date),
      });
    } finally {
      releaseRead.resolve();
      await prisma.supportTicket.deleteMany({ where: { id: ticket.id } });
      await prisma.user.deleteMany({ where: { id: staffUser.id } });
    }
  });

  it("commits a reply before a waiting archive proceeds when the reply wins", async () => {
    const { ticket, staffUser } = await createTicket();
    const emailStarted = deferred();
    const releaseEmail = deferred();
    const service = createService({
      email: async () => {
        emailStarted.resolve();
        await releaseEmail.promise;
      },
    });

    try {
      const reply = service.staffReply(
        ticket.id,
        staffUser.id,
        "Support Agent",
        "Reply",
        false,
      );
      await emailStarted.promise;
      await expect(archiveTicket(ticket.id)).resolves.toMatchObject({
        count: 1,
      });
      await expect(
        prisma.supportTicketMessage.findMany({
          where: { ticketId: ticket.id },
        }),
      ).resolves.toHaveLength(1);
      releaseEmail.resolve();
      await expect(reply).resolves.toMatchObject({ emailSent: true });
    } finally {
      releaseEmail.resolve();
      await prisma.supportTicket.deleteMany({ where: { id: ticket.id } });
      await prisma.user.deleteMany({ where: { id: staffUser.id } });
    }
  });

  it("does not send email when the reply message transaction rolls back", async () => {
    const { ticket, staffUser } = await createTicket("OPEN");
    const email = vi.fn().mockResolvedValue(undefined);
    const service = createService({ email });

    try {
      await expect(
        service.staffReply(
          ticket.id,
          "missing-author-id",
          "Support Agent",
          "Reply",
          false,
        ),
      ).rejects.toThrow();
      expect(email).not.toHaveBeenCalled();
      await expect(
        prisma.supportTicketMessage.count({ where: { ticketId: ticket.id } }),
      ).resolves.toBe(0);
    } finally {
      await prisma.supportTicket.deleteMany({ where: { id: ticket.id } });
      await prisma.user.deleteMany({ where: { id: staffUser.id } });
    }
  });
});
