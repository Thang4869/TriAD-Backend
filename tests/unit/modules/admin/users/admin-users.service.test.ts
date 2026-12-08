import { describe, expect, it, vi } from "vitest";
import { AdminUsersService } from "@modules/admin/users/admin-users.service";
import {
  AuthorizationError,
  ConflictError,
  ResourceNotFoundError,
} from "@shared/errors/application-error";
import type { AdminUsersRepository } from "@modules/admin/users/application/admin-users.repository.port";

const activeUser = {
  id: "user-1",
  role: "USER",
  email: "user@example.com",
  isSuspended: false,
  deletedAt: null,
};

function setup(overrides: Record<string, unknown> = {}) {
  const repository = {
    findPage: vi.fn().mockResolvedValue({ users: [], total: 0 }),
    findById: vi.fn().mockResolvedValue(activeUser),
    setSuspended: vi
      .fn()
      .mockResolvedValue({ ...activeUser, isSuspended: true }),
    softDelete: vi.fn().mockResolvedValue({
      ...activeUser,
      deletedAt: new Date(),
      isSuspended: true,
    }),
    restore: vi.fn().mockResolvedValue(activeUser),
    revokeSessions: vi
      .fn()
      .mockResolvedValue({ userId: "user-1", revokedRefreshSessions: 2 }),
    ...overrides,
  };
  return {
    repository,
    service: new AdminUsersService(
      repository as unknown as AdminUsersRepository,
    ),
  };
}

describe("AdminUsersService", () => {
  it("normalizes search, pagination and status filters", async () => {
    const { repository, service } = setup();
    await service.list({
      page: -1,
      limit: 500,
      search: "  test@example.com  ",
      status: "ACTIVE",
    });
    expect(repository.findPage).toHaveBeenCalledWith({
      page: 1,
      limit: 100,
      search: "test@example.com",
      status: "ACTIVE",
    });
  });

  it("prevents an administrator from locking their own account", async () => {
    const { repository, service } = setup();
    await expect(
      service.setLocked("user-1", "user-1", true),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect(repository.setSuspended).not.toHaveBeenCalled();
  });

  it("does not lock or unlock a deleted user", async () => {
    const { repository, service } = setup({
      findById: vi
        .fn()
        .mockResolvedValue({ ...activeUser, deletedAt: new Date() }),
    });
    await expect(
      service.setLocked("admin-1", "user-1", false),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(repository.setSuspended).not.toHaveBeenCalled();
  });

  it("locks an active user through the repository", async () => {
    const { repository, service } = setup();
    await service.setLocked("admin-1", "user-1", true);
    expect(repository.setSuspended).toHaveBeenCalledWith("user-1", true);
  });

  it("soft-deletes a user without permanent deletion", async () => {
    const { repository, service } = setup();
    await service.softDelete("admin-1", "user-1");
    expect(repository.softDelete).toHaveBeenCalledWith("user-1");
  });

  it("does not soft-delete an already deleted user", async () => {
    const { repository, service } = setup({
      findById: vi
        .fn()
        .mockResolvedValue({ ...activeUser, deletedAt: new Date() }),
    });
    await expect(
      service.softDelete("admin-1", "user-1"),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(repository.softDelete).not.toHaveBeenCalled();
  });

  it("restores only a soft-deleted user", async () => {
    const { repository, service } = setup({
      findById: vi
        .fn()
        .mockResolvedValue({ ...activeUser, deletedAt: new Date() }),
    });
    await service.restore("user-1");
    expect(repository.restore).toHaveBeenCalledWith("user-1");
  });

  it("rejects restoring a user that is not deleted", async () => {
    const { repository, service } = setup();
    await expect(service.restore("user-1")).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(repository.restore).not.toHaveBeenCalled();
  });

  it("rejects admin records from user management", async () => {
    const { service } = setup({
      findById: vi.fn().mockResolvedValue({ ...activeUser, role: "ADMIN" }),
    });
    await expect(service.get("admin-1")).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("revokes all sessions without allowing self-revocation", async () => {
    const { repository, service } = setup();
    await service.revokeSessions("admin-1", "user-1");
    expect(repository.revokeSessions).toHaveBeenCalledWith("user-1");
    await expect(
      service.revokeSessions("user-1", "user-1"),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });
});
