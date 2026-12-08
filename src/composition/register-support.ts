import { Lifetime, type Container } from "@core/di/container";
import { TOKENS } from "@core/di/tokens";
import { SupportService } from "@modules/support/support.service";
import { SupportController } from "@modules/support/support.controller";

export function registerSupportModule(container: Container): void {
  container.register(
    TOKENS.SupportController,
    (c) =>
      new SupportController(
        new SupportService(),
        c.resolve(TOKENS.AuditService),
      ),
    Lifetime.Transient,
  );
}
