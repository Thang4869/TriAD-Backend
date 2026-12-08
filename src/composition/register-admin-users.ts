import { Lifetime, type Container } from "@core/di/container";
import { TOKENS } from "@core/di/tokens";
import { PrismaAdminUsersRepository } from "@modules/admin/users/infrastructure/prisma-admin-users.repository";
import { AdminUsersService } from "@modules/admin/users/admin-users.service";
import { AdminUsersController } from "@modules/admin/users/admin-users.controller";

export function registerAdminUsersModule(container: Container): void {
  container.register(
    TOKENS.AdminUsersController,
    (c) =>
      new AdminUsersController(
        new AdminUsersService(new PrismaAdminUsersRepository()),
        c.resolve(TOKENS.AuditService),
      ),
    Lifetime.Transient,
  );
}
