import { createHash, createHmac } from "node:crypto";
import config from "@config";
import type { IAuthRepository } from "../application/ports/auth.repository.port";
import type { UserRegisteredEvent } from "@shared/domain/events/user-events";
import type { EmailService } from "@shared/services/email.service";

const VERIFY_EMAIL_TTL_SECONDS = 15 * 60;

/**
 * Registration events are replayable. The token is deterministic for the event,
 * while PostgreSQL decides whether that event may replace the current token.
 */
export class RegistrationVerificationHandler {
  constructor(
    private readonly repository: Pick<
      IAuthRepository,
      "findUserById" | "issueEmailVerificationToken"
    >,
    private readonly emailService: EmailService,
  ) {}

  async handle(event: UserRegisteredEvent): Promise<void> {
    const user = await this.repository.findUserById(event.aggregateId);
    if (!user || user.isVerified || user.isSuspended || user.deletedAt) return;

    const token = createHmac("sha256", config.JWT_PREAUTH_SECRET)
      .update(
        `registration-verification:v1:${event.aggregateId}:${event.occurredAt.toISOString()}`,
      )
      .digest("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const issued = await this.repository.issueEmailVerificationToken(
      user.id,
      tokenHash,
      new Date(Date.now() + VERIFY_EMAIL_TTL_SECONDS * 1000),
      "INITIAL",
    );

    // A resend or newer event already owns the authoritative token.
    if (!issued) return;

    const verifyUrl = `${config.FRONTEND_URL}/verify-email?token=${token}`;
    await this.emailService.sendVerificationEmail(
      { email: user.email, firstName: user.firstName },
      verifyUrl,
      `registration-verification-${user.id}`,
    );
  }
}
