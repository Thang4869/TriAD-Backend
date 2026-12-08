import { beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaAdminUsersRepository } from "@modules/admin/users/infrastructure/prisma-admin-users.repository";

const mocks = vi.hoisted(() => {
  const tx = {
    user: { update: vi.fn() },
    refreshToken: { deleteMany: vi.fn() },
  };
  const prisma = {
    user: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  return { tx, prisma };
});

vi.mock("@core/database/prisma", () => ({ default: mocks.prisma }));

const user = {
  id: "user-1",
  email: "member@example.com",
  firstName: "Member",
  lastName: "One",
  phone: null,
  role: "USER",
  isVerified: true,
  is2FAEnabled: false,
  isSuspended: false,
  deletedAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-02T00:00:00.000Z"),
  _count: { orders: 2, reviews: 1 },
};

describe("PrismaAdminUsersRepository", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.$transaction.mockImplementation(async (operation: unknown) => {
      if (Array.isArray(operation)) return Promise.all(operation);
      return (operation as (tx: typeof mocks.tx) => unknown)(mocks.tx);
    });
    mocks.prisma.user.findMany.mockResolvedValue([user]);
    mocks.prisma.user.count.mockResolvedValue(1);
    mocks.prisma.user.findUnique.mockResolvedValue(user);
    mocks.tx.user.update.mockResolvedValue(user);
    mocks.tx.refreshToken.deleteMany.mockResolvedValue({ count: 2 });
  });

  it("lists only regular users and applies status/search filters with pagination", async () => {
    const repository = new PrismaAdminUsersRepository();
    await expect(
      repository.findPage({
        page: 2,
        limit: 10,
        search: "member",
        status: "LOCKED",
      }),
    ).resolves.toMatchObject({
      users: [user],
      total: 1,
      page: 2,
      limit: 10,
      totalPages: 1,
    });

    const [query] = mocks.prisma.user.findMany.mock.calls[0];
    expect(query.where).toMatchObject({
      role: "USER",
      isSuspended: true,
      deletedAt: null,
      OR: [
        { email: { contains: "member", mode: "insensitive" } },
        { firstName: { contains: "member", mode: "insensitive" } },
        { lastName: { contains: "member", mode: "insensitive" } },
        { phone: { contains: "member" } },
      ],
    });
    expect(query.skip).toBe(10);
    expect(query.take).toBe(10);
  });

  it("returns only the safe user projection for detail views", async () => {
    await expect(
      new PrismaAdminUsersRepository().findById("user-1"),
    ).resolves.toEqual(user);
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "user-1" },
      select: expect.objectContaining({
        isSuspended: true,
        deletedAt: true,
      }),
    });
  });

  it("locks a user, increments the session version and deletes refresh sessions atomically", async () => {
    await new PrismaAdminUsersRepository().setSuspended("user-1", true);
    expect(mocks.tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "user-1" },
        data: { isSuspended: true, tokenVersion: { increment: 1 } },
      }),
    );
    expect(mocks.tx.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
    });
  });

  it("soft-deletes a user and revokes all sessions in one transaction", async () => {
    await new PrismaAdminUsersRepository().softDelete("user-1");
    expect(mocks.tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "user-1" },
        data: {
          deletedAt: expect.any(Date),
          isSuspended: true,
          tokenVersion: { increment: 1 },
        },
      }),
    );
    expect(mocks.tx.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
    });
  });

  it("restores a soft-deleted user without reviving previous sessions", async () => {
    await new PrismaAdminUsersRepository().restore("user-1");
    expect(mocks.tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "user-1" },
        data: {
          deletedAt: null,
          isSuspended: false,
          tokenVersion: { increment: 1 },
        },
      }),
    );
    expect(mocks.tx.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
    });
  });

  it("revokes sessions immediately through the session version and refresh-token deletion", async () => {
    await expect(
      new PrismaAdminUsersRepository().revokeSessions("user-1"),
    ).resolves.toEqual({
      userId: "user-1",
      revokedRefreshSessions: 2,
    });
    expect(mocks.tx.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { tokenVersion: { increment: 1 } },
      select: { id: true },
    });
    expect(mocks.tx.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
    });
  });
});
