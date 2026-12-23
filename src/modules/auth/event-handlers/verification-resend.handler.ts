import { createHash, createHmac } from "node:crypto";
import config from "@config";
import type { IAuthRepository } from "../application/ports/auth.repository.port";
import type { VerificationEmailResendRequestedEvent } from "@shared/domain/events/user-events";
import type { EmailService } from "@shared/services/email.service";

const VERIFY_EMAIL_TTL_MS = 15 * 60 * 1000;

/**
 * Reconstructs the resend token from its durable event identity.
 * The raw token is never persisted in PostgreSQL or the outbox payload.
 */
export class VerificationResendHandler {
  constructor(
    private readonly repository: Pick<
      IAuthRepository,
      "findUserById" | "isCurrentEmailVerificationToken"
    >,
    private readonly emailService: EmailService,
  ) {}

  async handle(event: VerificationEmailResendRequestedEvent): Promise<void> {
    const user = await this.repository.findUserById(event.aggregateId);
    if (!user || user.isVerified || user.isSuspended || user.deletedAt) return;

    const token = createHmac("sha256", config.JWT_PREAUTH_SECRET)
      .update(
        `verification-resend:v1:${event.aggregateId}:${event.occurredAt.toISOString()}`,
      )
      .digest("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const isCurrent = await this.repository.isCurrentEmailVerificationToken(
      user.id,
      tokenHash,
      new Date(),
    );

    // Superseded, consumed, expired or unavailable tokens must never be mailed.
    if (!isCurrent || Date.now() >= event.occurredAt.getTime() + VERIFY_EMAIL_TTL_MS) {
      return;
    }

    const verifyUrl = `${config.FRONTEND_URL}/verify-email?token=${token}`;
    await this.emailService.sendVerificationEmail(
      { email: user.email, firstName: user.firstName },
      verifyUrl,
      `verification-resend:${user.id}:${event.occurredAt.getTime()}`,
    );
  }
}
