import { Prisma } from "@prisma/client";
import prisma from "@core/database/prisma";
import type {
  AdminUserQuery,
  AdminUsersRepository,
} from "../application/admin-users.repository.port";

const userSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  phone: true,
  role: true,
  isVerified: true,
  is2FAEnabled: true,
  isSuspended: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { orders: true, reviews: true } },
} satisfies Prisma.UserSelect;

export class PrismaAdminUsersRepository implements AdminUsersRepository {
  async findPage(query: AdminUserQuery) {
    const where: Prisma.UserWhereInput = {
      role: "USER",
      ...(query.status === "ACTIVE"
        ? { isSuspended: false, deletedAt: null }
        : query.status === "LOCKED"
          ? { isSuspended: true, deletedAt: null }
          : query.status === "DELETED"
            ? { deletedAt: { not: null } }
            : {}),
      ...(query.search
        ? {
            OR: [
              { email: { contains: query.search, mode: "insensitive" } },
              { firstName: { contains: query.search, mode: "insensitive" } },
              { lastName: { contains: query.search, mode: "insensitive" } },
              { phone: { contains: query.search } },
            ],
          }
        : {}),
    };
    const [users, total] = await prisma.$transaction([
      prisma.user.findMany({
        where,
        select: userSelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.user.count({ where }),
    ]);
    return {
      users,
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
    };
  }

  findById(id: string) {
    return prisma.user.findUnique({ where: { id }, select: userSelect });
  }

  async setSuspended(id: string, isSuspended: boolean) {
    return prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: { isSuspended, tokenVersion: { increment: 1 } },
        select: userSelect,
      });
      await tx.refreshToken.deleteMany({ where: { userId: id } });
      return user;
    });
  }

  async softDelete(id: string) {
    return prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: {
          deletedAt: new Date(),
          isSuspended: true,
          tokenVersion: { increment: 1 },
        },
        select: userSelect,
      });
      await tx.refreshToken.deleteMany({ where: { userId: id } });
      return user;
    });
  }

  async restore(id: string) {
    return prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: {
          deletedAt: null,
          isSuspended: false,
          tokenVersion: { increment: 1 },
        },
        select: userSelect,
      });
      await tx.refreshToken.deleteMany({ where: { userId: id } });
      return user;
    });
  }

  async revokeSessions(id: string) {
    return prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: { tokenVersion: { increment: 1 } },
        select: { id: true },
      });
      const result = await tx.refreshToken.deleteMany({
        where: { userId: id },
      });
      return { userId: user.id, revokedRefreshSessions: result.count };
    });
  }
}
