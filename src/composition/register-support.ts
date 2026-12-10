import { Lifetime, type Container } from "@core/di/container";
import { TOKENS } from "@core/di/tokens";
import { SupportService } from "@modules/support/support.service";
import { SupportController } from "@modules/support/support.controller";
import { SupportTicketArchiveScheduler } from "@modules/support/application/services/support-ticket-archive.scheduler";
import { PrismaSupportRepository } from "@modules/support/infrastructure/repositories/prisma-support.repository";

export function registerSupportModule(container: Container): void {
  container.register(
    TOKENS.SupportService,
    (c) =>
      new SupportService(
        new PrismaSupportRepository(),
        c.resolve(TOKENS.EmailService),
      ),
    Lifetime.Singleton,
  );

  container.register(
    TOKENS.SupportController,
    (c) =>
      new SupportController(
        c.resolve(TOKENS.SupportService),
        c.resolve(TOKENS.AuditService),
      ),
    Lifetime.Transient,
  );

  container.register(
    TOKENS.SupportTicketArchiveScheduler,
    (c) => new SupportTicketArchiveScheduler(c.resolve(TOKENS.SupportService)),
    Lifetime.Singleton,
  );
}
