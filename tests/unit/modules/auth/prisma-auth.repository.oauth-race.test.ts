import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import {
  OAuthIdentityConflictError,
  OAuthIdentityUntrustedError,
  OAuthAccountDeletedError,
} from "@modules/auth/application/errors/oauth-identity.errors";

const { prismaMock, txMock } = vi.hoisted(() => {
  const txMock = {
    oAuthAccount: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
  };

  const prismaMock = {
    $transaction: vi.fn(),
    oAuthAccount: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
  };

  return { prismaMock, txMock };
});

vi.mock("@core/database/prisma", () => ({ default: prismaMock }));

import { PrismaAuthRepository } from "@modules/auth/infrastructure/repositories/prisma-auth.repository";

const identity = {
  provider: "GOOGLE" as const,
  subject: "provider-subject",
  email: "person@example.com",
  emailVerified: true,
  firstName: "Test",
  lastName: "User",
};

const user = {
  id: "user-1",
  email: identity.email,
  firstName: "Test",
  lastName: "User",
  isVerified: true,
};

function uniqueConflict() {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
  });
}

describe("PrismaAuthRepository OAuth unique-conflict recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(
      async (callback: (tx: typeof txMock) => Promise<unknown>) =>
        callback(txMock),
    );
  });

  it("returns an identity linked by the concurrent transaction", async () => {
    const linked = { user, created: false };
    prismaMock.$transaction.mockRejectedValueOnce(uniqueConflict());
    prismaMock.oAuthAccount.findUnique.mockResolvedValueOnce({ user });

    await expect(
      new PrismaAuthRepository().resolveOAuthIdentity(identity),
    ).resolves.toEqual(linked);

    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects linking an existing verified user after the initial transaction conflicts", async () => {
    const originalError = uniqueConflict();
    prismaMock.$transaction.mockRejectedValueOnce(originalError);
    prismaMock.oAuthAccount.findUnique.mockResolvedValueOnce(null);
    prismaMock.user.findUnique.mockResolvedValueOnce(user);

    await expect(
      new PrismaAuthRepository().resolveOAuthIdentity(identity),
    ).rejects.toBeInstanceOf(OAuthIdentityConflictError);

    expect(prismaMock.oAuthAccount.create).not.toHaveBeenCalled();
  });

  it("rejects a concurrent email collision without linking another provider", async () => {
    const conflict = uniqueConflict();
    prismaMock.$transaction.mockRejectedValueOnce(conflict);
    prismaMock.oAuthAccount.findUnique.mockResolvedValueOnce(null);
    prismaMock.user.findUnique.mockResolvedValueOnce(user);

    await expect(
      new PrismaAuthRepository().resolveOAuthIdentity(identity),
    ).rejects.toBeInstanceOf(OAuthIdentityConflictError);

    expect(prismaMock.oAuthAccount.create).not.toHaveBeenCalled();
  });

  it("rethrows the original unique conflict when no raced OAuth link or email account exists", async () => {
    const originalError = uniqueConflict();
    prismaMock.$transaction.mockRejectedValueOnce(originalError);
    prismaMock.oAuthAccount.findUnique.mockResolvedValueOnce(null);
    prismaMock.user.findUnique.mockResolvedValueOnce(null);

    await expect(
      new PrismaAuthRepository().resolveOAuthIdentity(identity),
    ).rejects.toBe(originalError);

    expect(prismaMock.oAuthAccount.create).not.toHaveBeenCalled();
  });

  it("rejects linking an unverified provider email to an existing account", async () => {
    const originalError = uniqueConflict();
    prismaMock.$transaction.mockRejectedValueOnce(originalError);
    prismaMock.oAuthAccount.findUnique.mockResolvedValueOnce(null);
    prismaMock.user.findUnique.mockResolvedValueOnce(user);

    await expect(
      new PrismaAuthRepository().resolveOAuthIdentity({
        ...identity,
        emailVerified: false,
      }),
    ).rejects.toBeInstanceOf(OAuthIdentityUntrustedError);

    expect(prismaMock.oAuthAccount.create).not.toHaveBeenCalled();
  });

  it("rethrows errors that are not Prisma unique conflicts", async () => {
    const originalError = new Error("database unavailable");
    prismaMock.$transaction.mockRejectedValueOnce(originalError);

    await expect(
      new PrismaAuthRepository().resolveOAuthIdentity(identity),
    ).rejects.toBe(originalError);

    expect(prismaMock.oAuthAccount.findUnique).not.toHaveBeenCalled();
  });
  it("rejects Google OAuth when the matching email belongs to a soft-deleted account", async () => {
    txMock.oAuthAccount.findUnique.mockResolvedValueOnce(null);
    txMock.user.findUnique.mockResolvedValueOnce({
      ...user,
      deletedAt: new Date(),
    });
    await expect(
      new PrismaAuthRepository().resolveOAuthIdentity(identity),
    ).rejects.toBeInstanceOf(OAuthAccountDeletedError);
    expect(txMock.user.create).not.toHaveBeenCalled();
  });

  it("rejects a raced Google email collision when the existing account is soft-deleted", async () => {
    prismaMock.$transaction.mockRejectedValueOnce(uniqueConflict());
    prismaMock.oAuthAccount.findUnique.mockResolvedValueOnce(null);
    prismaMock.user.findUnique.mockResolvedValueOnce({
      ...user,
      deletedAt: new Date(),
    });
    await expect(
      new PrismaAuthRepository().resolveOAuthIdentity(identity),
    ).rejects.toBeInstanceOf(OAuthAccountDeletedError);
  });
});
