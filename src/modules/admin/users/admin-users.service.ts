import {
  AuthorizationError,
  ConflictError,
  ResourceNotFoundError,
} from "@shared/errors/application-error";
import type {
  AdminUserQuery,
  AdminUsersRepository,
} from "./application/admin-users.repository.port";

export class AdminUsersService {
  constructor(private readonly repository: AdminUsersRepository) {}

  list(params: Partial<AdminUserQuery>) {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(100, Math.max(1, params.limit ?? 20));
    return this.repository.findPage({
      page,
      limit,
      search: params.search?.trim().slice(0, 120) || undefined,
      status: params.status ?? "ALL",
    });
  }

  async get(id: string) {
    const user = await this.repository.findById(id);
    if (!user || user.role !== "USER")
      throw new ResourceNotFoundError("User not found");
    return user;
  }

  async setLocked(actorId: string, id: string, locked: boolean) {
    this.assertNotSelf(actorId, id);
    const user = await this.get(id);
    if (user.deletedAt)
      throw new ConflictError("Deleted user must be restored first");
    if (user.isSuspended === locked) return user;
    return this.repository.setSuspended(id, locked);
  }

  async softDelete(actorId: string, id: string) {
    this.assertNotSelf(actorId, id);
    const user = await this.get(id);
    if (user.deletedAt) throw new ConflictError("User is already deleted");
    return this.repository.softDelete(id);
  }

  async restore(id: string) {
    const user = await this.get(id);
    if (!user.deletedAt) throw new ConflictError("User is not deleted");
    return this.repository.restore(id);
  }

  async revokeSessions(actorId: string, id: string) {
    this.assertNotSelf(actorId, id);
    const user = await this.get(id);
    if (user.deletedAt) throw new ConflictError("User is deleted");
    return this.repository.revokeSessions(id);
  }

  private assertNotSelf(actorId: string, targetId: string) {
    if (actorId === targetId)
      throw new AuthorizationError(
        "Administrators cannot change their own account here",
      );
  }
}
