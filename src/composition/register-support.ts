import { Lifetime, type Container } from "@core/di/container";
import { TOKENS } from "@core/di/tokens";
import { SupportService } from "@modules/support/support.service";
import { SupportController } from "@modules/support/support.controller";
import { PrismaSupportRepository } from "@modules/support/infrastructure/repositories/prisma-support.repository";

export function registerSupportModule(container: Container): void {
  container.register(
    TOKENS.SupportController,
    (c) =>
      new SupportController(
        new SupportService(
          new PrismaSupportRepository(),
          c.resolve(TOKENS.EmailService),
        ),
        c.resolve(TOKENS.AuditService),
      ),
    Lifetime.Transient,
  );
}
