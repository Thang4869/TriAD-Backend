import type { Container } from "@core/di/container";
import { TOKENS } from "@core/di/tokens";

import { ProjectionHandler } from "@core/outbox/projection-handler";
import { OrderPlacedHandler } from "@modules/checkout/event-handlers/order-placed.handler";
import { RegistrationVerificationHandler } from "@modules/auth/event-handlers/registration-verification.handler";
import { VerificationResendHandler } from "@modules/auth/event-handlers/verification-resend.handler";
import { OrderStatusChangedHandler } from "@modules/orders/event-handlers/order-status-changed.handler";

export function registerDomainEventHandlers(container: Container): void {
  container.register(
    TOKENS.ProjectionHandler,
    (c) => new ProjectionHandler(c.resolve(TOKENS.ProjectionStore)),
  );

  container.register(
    TOKENS.OrderPlacedHandler,
    (c) => new OrderPlacedHandler(c.resolve(TOKENS.EmailService)),
  );

  container.register(
    TOKENS.RegistrationVerificationHandler,
    (c) =>
      new RegistrationVerificationHandler(
        c.resolve(TOKENS.AuthRepository),
        c.resolve(TOKENS.EmailService),
      ),
  );

  container.register(
    TOKENS.VerificationResendHandler,
    (c) =>
      new VerificationResendHandler(
        c.resolve(TOKENS.AuthRepository),
        c.resolve(TOKENS.EmailService),
      ),
  );

  container.register(
    TOKENS.OrderStatusChangedHandler,
    (c) =>
      new OrderStatusChangedHandler(c.resolve(TOKENS.NotificationsService)),
  );
}
