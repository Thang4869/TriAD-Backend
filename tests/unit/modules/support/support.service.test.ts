import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "crypto";

const { prismaMock, txMock } = vi.hoisted(() => {
  const txMock = {
    user: { findUnique: vi.fn(), update: vi.fn() },
    refreshToken: { deleteMany: vi.fn() },
    supportTicket: { update: vi.fn() },
  };
  const prismaMock = {
    $transaction: vi.fn(),
    supportTicket: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    supportTicketMessage: { create: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
  };
  return { prismaMock, txMock };
});

vi.mock("@core/database/prisma", () => ({ default: prismaMock }));

const createService = () => new SupportService({ client: prismaMock } as never);

import { SupportService } from "@modules/support/support.service";

const hash = (value: string) =>
  crypto.createHash("sha256").update(value).digest("hex");

describe("SupportService public ticket access and account recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(
      (callback: (tx: typeof txMock) => unknown) => callback(txMock),
    );
  });

  it("stores only a hash of the public ticket access token", async () => {
    prismaMock.supportTicket.create.mockImplementation(
      async ({ data, select }) => ({
        id: "ticket-1",
        ticketNumber: data.ticketNumber,
        status: "OPEN",
        createdAt: new Date(),
      }),
    );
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

  it("restores the original account and invalidates its previous sessions", async () => {
    prismaMock.supportTicket.findUnique.mockResolvedValue({
      id: "ticket-1",
      ticketNumber: "SUP-2026-ABCD1234",
      type: "ACCOUNT_RECOVERY",
      status: "APPROVED",
      relatedEmail: "user@example.com",
    });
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
    txMock.supportTicket.update.mockResolvedValue({
      id: "ticket-1",
      status: "RESOLVED",
    });

    const result = await createService().restoreAccount("ticket-1");
    expect(result.user.deletedAt).toBeNull();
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
    expect(txMock.supportTicket.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "ticket-1" },
        data: { status: "RESOLVED" },
      }),
    );
  });
  it("allows an administrator to grant support access to an active user", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-2",
      email: "agent@example.com",
      role: "USER",
      deletedAt: null,
      isSuspended: false,
    });
    txMock.user.update.mockResolvedValue({
      id: "user-2",
      email: "agent@example.com",
      role: "SUPPORT",
    });
    txMock.refreshToken.deleteMany.mockResolvedValue({ count: 1 });
    await expect(
      createService().setAgentAccess("agent@example.com", true),
    ).resolves.toMatchObject({ role: "SUPPORT" });
    expect(txMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "user-2" },
        data: expect.objectContaining({
          role: "SUPPORT",
          tokenVersion: { increment: 1 },
        }),
      }),
    );
    expect(txMock.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-2" },
    });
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
