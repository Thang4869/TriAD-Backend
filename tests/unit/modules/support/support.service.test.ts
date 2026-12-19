import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "crypto";

const { prismaMock, txMock } = vi.hoisted(() => {
  const txMock = {
    user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    refreshToken: { deleteMany: vi.fn() },
    supportTicket: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    supportTicketMessage: { create: vi.fn() },
  };
  const prismaMock = {
    $transaction: vi.fn(),
    supportTicket: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
    },
    supportTicketMessage: { create: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
  };
  return { prismaMock, txMock };
});

vi.mock("@core/database/prisma", () => ({ default: prismaMock }));

const emailServiceMock = {
  sendSupportTicketCreated: vi.fn().mockResolvedValue(undefined),
  sendSupportTicketReply: vi.fn().mockResolvedValue(undefined),
};
const createService = () =>
  new SupportService({ client: prismaMock } as never, emailServiceMock);

import { SupportService } from "@modules/support/support.service";

const hash = (value: string) =>
  crypto.createHash("sha256").update(value).digest("hex");

describe("SupportService public ticket access and account recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    txMock.supportTicket.updateMany.mockReset().mockResolvedValue({ count: 1 });
    txMock.supportTicketMessage.create
      .mockReset()
      .mockResolvedValue({ id: "message-default" });
    emailServiceMock.sendSupportTicketCreated.mockResolvedValue(undefined);
    emailServiceMock.sendSupportTicketReply.mockResolvedValue(undefined);
    prismaMock.$transaction.mockImplementation(
      (callback: (tx: typeof txMock) => unknown) => callback(txMock),
    );
    prismaMock.supportTicket.updateMany.mockResolvedValue({ count: 0 });
  });

  it("archives all completed tickets with one filtered bulk update", async () => {
    const now = new Date("2026-12-11T00:00:00.000Z");
    prismaMock.supportTicket.updateMany.mockResolvedValue({ count: 3 });

    const result = await createService().archiveCompletedTickets(now);

    expect(prismaMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: {
        status: { in: ["RESOLVED", "CLOSED", "REJECTED"] },
        archivedAt: null,
      },
      data: { archivedAt: now },
    });
    expect(result).toEqual({ archivedCount: 3, archivedAt: now });
  });

  it("stores only a hash of the public ticket access token", async () => {
    prismaMock.supportTicket.create.mockImplementation(async ({ data }) => ({
      id: "ticket-1",
      ticketNumber: data.ticketNumber,
      status: "OPEN",
      createdAt: new Date(),
    }));
    const result = await createService().create({
      name: "Test User",
      email: "test@example.com",
      type: "OTHER",
      subject: "Need account help",
      description: "I need help with an account issue.",
    });
    const stored = prismaMock.supportTicket.create.mock.calls[0][0].data;
    expect(stored.accessTokenHash).toBe(hash(result.accessToken));
    expect(stored.accessTokenHash).not.toBe(result.accessToken);
    expect(result.accessToken).toHaveLength(43);
    expect(result.emailSent).toBe(true);
    expect(emailServiceMock.sendSupportTicketCreated).toHaveBeenCalledWith(
      { email: "test@example.com", name: "Test User" },
      { ticketNumber: result.ticketNumber },
      "support-ticket-created-ticket-1",
    );
  });

  it("keeps the ticket created when the confirmation email queue is unavailable", async () => {
    prismaMock.supportTicket.create.mockResolvedValue({
      id: "ticket-2",
      ticketNumber: "SUP-2026-EMAIL123",
      status: "OPEN",
      createdAt: new Date(),
    });
    emailServiceMock.sendSupportTicketCreated.mockRejectedValueOnce(
      new Error("queue unavailable"),
    );

    const result = await createService().create({
      name: "Test User",
      email: "test@example.com",
      type: "OTHER",
      subject: "Need account help",
      description: "I need help with an account issue.",
    });

    expect(result.ticketNumber).toBe("SUP-2026-EMAIL123");
    expect(result.emailSent).toBe(false);
    expect(result.accessToken).toHaveLength(43);
  });
  it("returns public ticket data only when the secret access token matches", async () => {
    const accessToken = "a".repeat(43);
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      ticketNumber: "SUP-2026-ABCD1234",
      accessTokenHash: hash(accessToken),
      messages: [],
    });
    await expect(
      createService().lookup("SUP-2026-ABCD1234", accessToken),
    ).resolves.toMatchObject({
      ticketNumber: "SUP-2026-ABCD1234",
      messages: [],
    });
    await expect(
      createService().lookup("SUP-2026-ABCD1234", "b".repeat(43)),
    ).rejects.toThrow("Support request not found");
  });

  it("atomically reopens an active ticket before storing a public reply", async () => {
    const accessToken = "a".repeat(43);
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      accessTokenHash: hash(accessToken),
      status: "IN_PROGRESS",
      requesterName: "Test User",
    });
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    txMock.supportTicketMessage.create.mockResolvedValue({ id: "message-1" });

    await expect(
      createService().publicReply(
        "SUP-2026-ABCD1234",
        accessToken,
        "  More details  ",
      ),
    ).resolves.toEqual({ ticketNumber: "SUP-2026-ABCD1234" });

    expect(txMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: {
        id: "ticket-1",
        status: { notIn: ["CLOSED", "RESOLVED", "REJECTED"] },
      },
      data: { status: "OPEN" },
    });
    expect(txMock.supportTicketMessage.create).toHaveBeenCalledWith({
      data: {
        ticketId: "ticket-1",
        authorName: "Test User",
        body: "More details",
      },
    });
    expect(
      txMock.supportTicket.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(
      txMock.supportTicketMessage.create.mock.invocationCallOrder[0],
    );
  });

  it("does not add a public reply when a concurrent update has closed the ticket", async () => {
    const accessToken = "a".repeat(43);
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      accessTokenHash: hash(accessToken),
      status: "IN_PROGRESS",
      requesterName: "Test User",
    });
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      createService().publicReply("SUP-2026-ABCD1234", accessToken, "A reply"),
    ).rejects.toThrow("This support request is closed");

    expect(txMock.supportTicketMessage.create).not.toHaveBeenCalled();
  });

  it("does not create a reply when the conditional ticket update fails", async () => {
    const accessToken = "a".repeat(43);
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      accessTokenHash: hash(accessToken),
      status: "OPEN",
      requesterName: "Test User",
    });
    txMock.supportTicket.updateMany.mockRejectedValue(
      new Error("ticket update failed"),
    );

    await expect(
      createService().publicReply("SUP-2026-ABCD1234", accessToken, "A reply"),
    ).rejects.toThrow("ticket update failed");
    expect(txMock.supportTicketMessage.create).not.toHaveBeenCalled();
  });

  it("propagates message persistence failures from the public reply transaction", async () => {
    const accessToken = "a".repeat(43);
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      accessTokenHash: hash(accessToken),
      status: "OPEN",
      requesterName: "Test User",
    });
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    txMock.supportTicketMessage.create.mockRejectedValue(
      new Error("message persistence failed"),
    );

    await expect(
      createService().publicReply("SUP-2026-ABCD1234", accessToken, "A reply"),
    ).rejects.toThrow("message persistence failed");
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
  });

  it("requires an approved recovery ticket before restoring a deleted account", async () => {
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      type: "ACCOUNT_RECOVERY",
      status: "IN_PROGRESS",
      relatedEmail: "user@example.com",
    });
    await expect(createService().restoreAccount("ticket-1")).rejects.toThrow(
      "approved account-recovery request",
    );
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("does not restore an account when approval was revoked before the atomic claim", async () => {
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      ticketNumber: "SUP-2026-ABCD1234",
      type: "ACCOUNT_RECOVERY",
      status: "APPROVED",
      relatedEmail: "user@example.com",
    });
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 0 });

    await expect(createService().restoreAccount("ticket-1")).rejects.toThrow(
      "approval changed before the account could be restored",
    );

    expect(txMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: {
        id: "ticket-1",
        type: "ACCOUNT_RECOVERY",
        status: "APPROVED",
        relatedEmail: "user@example.com",
      },
      data: {
        status: "RESOLVED",
        resolvedAt: expect.any(Date),
        archivedAt: null,
      },
    });
    expect(txMock.user.findUnique).not.toHaveBeenCalled();
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(txMock.refreshToken.deleteMany).not.toHaveBeenCalled();
  });

  it("restores the original account and invalidates its previous sessions", async () => {
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      ticketNumber: "SUP-2026-ABCD1234",
      type: "ACCOUNT_RECOVERY",
      status: "APPROVED",
      relatedEmail: "user@example.com",
    });
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    txMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      deletedAt: new Date(),
    });
    txMock.user.update.mockResolvedValue({
      id: "user-1",
      email: "user@example.com",
      deletedAt: null,
      isSuspended: false,
    });
    txMock.refreshToken.deleteMany.mockResolvedValue({ count: 2 });
    const result = await createService().restoreAccount("ticket-1");
    expect(result.user.deletedAt).toBeNull();
    expect(txMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: {
        id: "ticket-1",
        type: "ACCOUNT_RECOVERY",
        status: "APPROVED",
        relatedEmail: "user@example.com",
      },
      data: {
        status: "RESOLVED",
        resolvedAt: expect.any(Date),
        archivedAt: null,
      },
    });
    expect(txMock.supportTicket.update).not.toHaveBeenCalled();
    expect(txMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "user-1" },
        data: expect.objectContaining({
          deletedAt: null,
          isSuspended: false,
          tokenVersion: { increment: 1 },
        }),
      }),
    );
    expect(txMock.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
    });
    expect(txMock.supportTicket.update).not.toHaveBeenCalled();
  });
  it("filters the ticket queue by status, type, and requester identity fields", async () => {
    prismaMock.$transaction.mockResolvedValueOnce([[], 0]);

    await createService().list(
      1,
      20,
      "OPEN",
      "ACCOUNT_RECOVERY",
      "contact@example.com",
    );

    expect(prismaMock.supportTicket.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "OPEN",
          type: "ACCOUNT_RECOVERY",
          OR: expect.arrayContaining([
            {
              requesterEmail: {
                contains: "contact@example.com",
                mode: "insensitive",
              },
            },
            {
              requesterPhone: {
                contains: "contact@example.com",
                mode: "insensitive",
              },
            },
          ]),
        }),
        take: 20,
        skip: 0,
      }),
    );
    expect(prismaMock.supportTicket.updateMany).not.toHaveBeenCalled();
  });

  it("archives only terminal tickets older than the configured retention period", async () => {
    const now = new Date("2026-12-11T00:00:00.000Z");
    await createService().archiveExpiredTickets(now);
    expect(prismaMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: {
        status: { in: ["RESOLVED", "CLOSED", "REJECTED"] },
        resolvedAt: { lte: new Date("2026-11-11T00:00:00.000Z") },
        archivedAt: null,
      },
      data: { archivedAt: now },
    });
  });

  it("requires a terminal status before manually archiving a ticket", async () => {
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      status: "IN_PROGRESS",
      archivedAt: null,
    });
    await expect(createService().archiveTicket("ticket-1")).rejects.toThrow(
      "Only completed support tickets can be archived",
    );
    expect(prismaMock.supportTicket.update).not.toHaveBeenCalled();
  });

  it("archives a resolved ticket and records its archive timestamp", async () => {
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      ticketNumber: "SUP-2026-ABCD1234",
      status: "RESOLVED",
      archivedAt: null,
    });
    const archivedTicket = {
      id: "ticket-1",
      ticketNumber: "SUP-2026-ABCD1234",
      status: "RESOLVED",
      archivedAt: new Date(),
    };
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    txMock.supportTicket.findUnique.mockResolvedValue(archivedTicket);

    await expect(createService().archiveTicket("ticket-1")).resolves.toEqual(
      archivedTicket,
    );
    expect(txMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: {
        id: "ticket-1",
        status: { in: ["RESOLVED", "CLOSED", "REJECTED"] },
        archivedAt: null,
      },
      data: { archivedAt: expect.any(Date) },
    });
    expect(txMock.supportTicket.findUnique).toHaveBeenCalledWith({
      where: { id: "ticket-1" },
      select: { id: true, ticketNumber: true, status: true, archivedAt: true },
    });
    expect(prismaMock.supportTicket.update).not.toHaveBeenCalled();
  });

  it("rejects a stale completed status when the conditional archive write no longer matches", async () => {
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      status: "RESOLVED",
      archivedAt: null,
    });
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 0 });

    await expect(createService().archiveTicket("ticket-1")).rejects.toThrow(
      "Support ticket changed before it could be archived",
    );

    expect(txMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: {
        id: "ticket-1",
        status: { in: ["RESOLVED", "CLOSED", "REJECTED"] },
        archivedAt: null,
      },
      data: { archivedAt: expect.any(Date) },
    });
    expect(txMock.supportTicket.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.supportTicket.update).not.toHaveBeenCalled();
  });

  it("updates an unarchived ticket status with a conditional write", async () => {
    const updatedTicket = {
      id: "ticket-1",
      ticketNumber: "SUP-2026-ABCD1234",
      status: "IN_PROGRESS",
      assignedToId: null,
      resolvedAt: null,
      archivedAt: null,
      updatedAt: new Date("2026-12-12T00:00:00.000Z"),
    };
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      status: "OPEN",
      archivedAt: null,
    });
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    txMock.supportTicket.findUnique.mockResolvedValue(updatedTicket);

    await expect(
      createService().updateStatus("ticket-1", "IN_PROGRESS"),
    ).resolves.toEqual(updatedTicket);

    expect(txMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: { id: "ticket-1", archivedAt: null },
      data: { status: "IN_PROGRESS", resolvedAt: null },
    });
    expect(txMock.supportTicket.findUnique).toHaveBeenCalledWith({
      where: { id: "ticket-1" },
      select: {
        id: true,
        ticketNumber: true,
        status: true,
        assignedToId: true,
        resolvedAt: true,
        archivedAt: true,
        updatedAt: true,
      },
    });
  });

  it("does not overwrite a concurrent bulk archive when updating ticket status", async () => {
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      status: "RESOLVED",
      archivedAt: null,
    });
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      createService().updateStatus("ticket-1", "OPEN"),
    ).rejects.toThrow(
      "Support ticket was archived or changed before its status could be updated",
    );

    expect(txMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: { id: "ticket-1", archivedAt: null },
      data: { status: "OPEN", resolvedAt: null },
    });
    expect(txMock.supportTicket.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.supportTicket.update).not.toHaveBeenCalled();
  });

  it("blocks status changes and staff replies while a ticket is archived", async () => {
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      status: "RESOLVED",
      archivedAt: new Date(),
    });

    await expect(
      createService().updateStatus("ticket-1", "OPEN"),
    ).rejects.toThrow("Restore the archived ticket before updating its status");
    await expect(
      createService().staffReply(
        "ticket-1",
        "agent-1",
        "agent@example.com",
        "Reply",
        false,
      ),
    ).rejects.toThrow("Restore the archived ticket before replying");
    expect(prismaMock.supportTicketMessage.create).not.toHaveBeenCalled();
  });

  it("restores an archived ticket only when its observed archive timestamp is unchanged", async () => {
    const archivedAt = new Date("2026-12-19T10:00:00.000Z");
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      status: "RESOLVED",
      archivedAt,
    });
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    txMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      ticketNumber: "SUP-2026-ABCD1234",
      status: "RESOLVED",
      archivedAt: null,
    });

    await expect(
      createService().restoreArchivedTicket("ticket-1"),
    ).resolves.toMatchObject({
      status: "RESOLVED",
      archivedAt: null,
    });
    expect(txMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: { id: "ticket-1", archivedAt },
      data: { archivedAt: null, resolvedAt: expect.any(Date) },
    });
    expect(txMock.supportTicket.findUnique).toHaveBeenCalledWith({
      where: { id: "ticket-1" },
      select: { id: true, ticketNumber: true, status: true, archivedAt: true },
    });
    expect(prismaMock.supportTicket.update).not.toHaveBeenCalled();
  });

  it("rejects a stale restore when the ticket was restored and archived again", async () => {
    const previousArchive = new Date("2026-12-19T10:00:00.000Z");
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      status: "RESOLVED",
      archivedAt: previousArchive,
    });
    txMock.supportTicket.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      createService().restoreArchivedTicket("ticket-1"),
    ).rejects.toThrow("archive state changed before it could be restored");

    expect(txMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: { id: "ticket-1", archivedAt: previousArchive },
      data: { archivedAt: null, resolvedAt: expect.any(Date) },
    });
    expect(txMock.supportTicket.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.supportTicket.update).not.toHaveBeenCalled();
  });

  it("returns global ticket counts grouped by status and type", async () => {
    prismaMock.supportTicket.count
      .mockResolvedValueOnce(10)
      .mockResolvedValueOnce(2);
    prismaMock.supportTicket.groupBy
      .mockResolvedValueOnce([
        { status: "OPEN", _count: { _all: 4 } },
        { status: "IN_PROGRESS", _count: { _all: 3 } },
      ])
      .mockResolvedValueOnce([
        { type: "ACCOUNT_RECOVERY", _count: { _all: 5 } },
        { type: "ORDER_REFUND", _count: { _all: 7 } },
      ]);

    await expect(createService().summary()).resolves.toEqual({
      total: 10,
      archived: 2,
      byStatus: { OPEN: 4, IN_PROGRESS: 3 },
      byType: { ACCOUNT_RECOVERY: 5, ORDER_REFUND: 7 },
    });
    expect(prismaMock.supportTicket.updateMany).not.toHaveBeenCalled();
  });

  it("sends public staff replies to the ticket requester by email", async () => {
    prismaMock.supportTicket.findUnique
      .mockResolvedValueOnce({
        id: "ticket-1",
        ticketNumber: "SUP-2026-ABCD1234",
        subject: "Account help",
        requesterName: "Test User",
        requesterEmail: "test@example.com",
      })
      .mockResolvedValueOnce({
        id: "ticket-1",
        ticketNumber: "SUP-2026-ABCD1234",
        accessTokenHash: "hidden",
        messages: [],
      });
    txMock.supportTicketMessage.create.mockResolvedValueOnce({
      id: "message-1",
    });

    const result = await createService().staffReply(
      "ticket-1",
      "admin-1",
      "admin@example.com",
      "We reviewed your request.",
      false,
    );

    expect(txMock.supportTicket.updateMany).toHaveBeenCalledWith({
      where: { id: "ticket-1", archivedAt: null },
      data: { updatedAt: expect.any(Date) },
    });
    expect(emailServiceMock.sendSupportTicketReply).toHaveBeenCalledWith(
      { email: "test@example.com", name: "Test User" },
      { ticketNumber: "SUP-2026-ABCD1234", subject: "Account help" },
      { body: "We reviewed your request." },
      "support-ticket-reply-message-1",
    );
    expect(result.emailSent).toBe(true);
  });

  it("does not email customers for internal staff notes", async () => {
    prismaMock.supportTicket.findUnique
      .mockResolvedValueOnce({
        id: "ticket-1",
        ticketNumber: "SUP-2026-ABCD1234",
        subject: "Account help",
        requesterName: "Test User",
        requesterEmail: "test@example.com",
      })
      .mockResolvedValueOnce({
        id: "ticket-1",
        ticketNumber: "SUP-2026-ABCD1234",
        accessTokenHash: "hidden",
        messages: [],
      });
    txMock.supportTicketMessage.create.mockResolvedValueOnce({
      id: "message-2",
    });

    const result = await createService().staffReply(
      "ticket-1",
      "admin-1",
      "admin@example.com",
      "Please verify the account first.",
      true,
    );

    expect(emailServiceMock.sendSupportTicketReply).not.toHaveBeenCalled();
    expect(result.emailSent).toBe(false);
  });

  it("keeps the staff reply saved and reports email delivery failure", async () => {
    prismaMock.supportTicket.findUnique
      .mockResolvedValueOnce({
        id: "ticket-1",
        ticketNumber: "SUP-2026-ABCD1234",
        subject: "Account help",
        requesterName: "Test User",
        requesterEmail: "test@example.com",
      })
      .mockResolvedValueOnce({
        id: "ticket-1",
        ticketNumber: "SUP-2026-ABCD1234",
        accessTokenHash: "hidden",
        messages: [],
      });
    txMock.supportTicketMessage.create.mockResolvedValue({
      id: "message-3",
    });
    emailServiceMock.sendSupportTicketReply.mockRejectedValueOnce(
      new Error("queue unavailable"),
    );

    const result = await createService().staffReply(
      "ticket-1",
      "admin-1",
      "admin@example.com",
      "We reviewed your request.",
      false,
    );

    expect(result.emailSent).toBe(false);
    expect(txMock.supportTicketMessage.create).toHaveBeenCalledOnce();
  });

  it("does not email when a staff reply transaction cannot persist its message", async () => {
    prismaMock.supportTicket.findUnique.mockResolvedValueOnce({
      id: "ticket-1",
      ticketNumber: "SUP-2026-ABCD1234",
      subject: "Account help",
      requesterName: "Test User",
      requesterEmail: "test@example.com",
      archivedAt: null,
    });
    txMock.supportTicketMessage.create.mockRejectedValueOnce(
      new Error("message persistence failed"),
    );

    await expect(
      createService().staffReply(
        "ticket-1",
        "admin-1",
        "admin@example.com",
        "Reply",
        false,
      ),
    ).rejects.toThrow("message persistence failed");

    expect(emailServiceMock.sendSupportTicketReply).not.toHaveBeenCalled();
  });

  it("allows an administrator to grant support access to an active user", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-2",
      email: "agent@example.com",
      role: "USER",
      deletedAt: null,
      isSuspended: false,
    });
    txMock.user.updateMany.mockResolvedValue({ count: 1 });
    txMock.user.findUnique.mockResolvedValue({
      id: "user-2",
      email: "agent@example.com",
      role: "SUPPORT",
    });
    txMock.refreshToken.deleteMany.mockResolvedValue({ count: 1 });
    await expect(
      createService().setAgentAccess("agent@example.com", true),
    ).resolves.toMatchObject({ role: "SUPPORT" });
    expect(txMock.user.updateMany).toHaveBeenCalledWith({
      where: {
        id: "user-2",
        role: "USER",
        deletedAt: null,
        isSuspended: false,
      },
      data: {
        role: "SUPPORT",
        tokenVersion: { increment: 1 },
      },
    });
    expect(txMock.user.findUnique).toHaveBeenCalledWith({
      where: { id: "user-2" },
      select: { id: true, email: true, role: true },
    });
    expect(txMock.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-2" },
    });
  });

  it("rejects stale agent-access changes after the account state changes", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-2",
      email: "agent@example.com",
      role: "USER",
      deletedAt: null,
      isSuspended: false,
    });
    txMock.user.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      createService().setAgentAccess("agent@example.com", true),
    ).rejects.toThrow("User access changed before support-agent permissions");

    expect(txMock.user.updateMany).toHaveBeenCalledWith({
      where: {
        id: "user-2",
        role: "USER",
        deletedAt: null,
        isSuspended: false,
      },
      data: {
        role: "SUPPORT",
        tokenVersion: { increment: 1 },
      },
    });
    expect(txMock.user.findUnique).not.toHaveBeenCalled();
    expect(txMock.refreshToken.deleteMany).not.toHaveBeenCalled();
  });

  it("rejects support access for a deleted or locked account", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-2",
      email: "agent@example.com",
      role: "USER",
      deletedAt: new Date(),
      isSuspended: false,
    });
    await expect(
      createService().setAgentAccess("agent@example.com", true),
    ).rejects.toThrow("locked or deleted");
    expect(txMock.user.update).not.toHaveBeenCalled();
  });
});
