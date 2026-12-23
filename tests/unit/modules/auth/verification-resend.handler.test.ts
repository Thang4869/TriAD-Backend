import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import config from "@config";
import { VerificationEmailResendRequestedEvent } from "@shared/domain/events/user-events";
import { VerificationResendHandler } from "@modules/auth/event-handlers/verification-resend.handler";
import type { IAuthRepository } from "@modules/auth/application/ports/auth.repository.port";
import type { EmailService } from "@shared/services/email.service";

const user = {
  id: "user-resend-1",
  email: "resend@example.com",
  firstName: "Resend",
  isVerified: false,
  isSuspended: false,
  deletedAt: null,
};

function createHandler() {
  const findUserById = vi.fn().mockResolvedValue(user);
  const isCurrentEmailVerificationToken = vi.fn().mockResolvedValue(true);
  const sendVerificationEmail = vi.fn().mockResolvedValue(undefined);
  const handler = new VerificationResendHandler(
    { findUserById, isCurrentEmailVerificationToken } as unknown as Pick<
      IAuthRepository,
      "findUserById" | "isCurrentEmailVerificationToken"
    >,
    { sendVerificationEmail } as unknown as EmailService,
  );
  return {
    handler,
    findUserById,
    isCurrentEmailVerificationToken,
    sendVerificationEmail,
  };
}

describe("VerificationResendHandler", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reconstructs a stable token and idempotency key when an event is replayed", async () => {
    const { handler, isCurrentEmailVerificationToken, sendVerificationEmail } =
      createHandler();
    const event = new VerificationEmailResendRequestedEvent(user.id);

    await handler.handle(event);
    await handler.handle(event);

    expect(isCurrentEmailVerificationToken).toHaveBeenCalledTimes(2);
    const firstUrl = vi.mocked(sendVerificationEmail).mock.calls[0][1];
    const secondUrl = vi.mocked(sendVerificationEmail).mock.calls[1][1];
    expect(firstUrl).toBe(secondUrl);

    const token = new URL(firstUrl).searchParams.get("token");
    const expectedToken = crypto
      .createHmac("sha256", config.JWT_PREAUTH_SECRET)
      .update(
        `verification-resend:v1:${user.id}:${event.requestId}`,
      )
      .digest("hex");
    expect(token).toBe(expectedToken);
    expect(
      crypto.createHash("sha256").update(token!).digest("hex"),
    ).toMatch(/^[a-f0-9]{64}$/);
    expect(sendVerificationEmail).toHaveBeenCalledWith(
      { email: user.email, firstName: user.firstName },
      firstUrl,
      `verification-resend:${user.id}:${event.requestId}`,
    );
  });

  it("does not enqueue superseded, expired or unavailable tokens", async () => {
    const {
      handler,
      findUserById,
      isCurrentEmailVerificationToken,
      sendVerificationEmail,
    } = createHandler();
    vi.mocked(isCurrentEmailVerificationToken).mockResolvedValueOnce(false);

    await handler.handle(new VerificationEmailResendRequestedEvent(user.id));

    const expiredEvent = new VerificationEmailResendRequestedEvent(user.id);
    Object.defineProperty(expiredEvent, "occurredAt", {
      value: new Date(Date.now() - 16 * 60 * 1000),
    });
    await handler.handle(expiredEvent);

    vi.mocked(findUserById).mockResolvedValueOnce(null);
    await handler.handle(new VerificationEmailResendRequestedEvent(user.id));

    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it("propagates queue errors so the outbox relay can retry", async () => {
    const { handler, sendVerificationEmail } = createHandler();
    vi.mocked(sendVerificationEmail).mockRejectedValueOnce(
      new Error("queue unavailable"),
    );

    await expect(
      handler.handle(new VerificationEmailResendRequestedEvent(user.id)),
    ).rejects.toThrow("queue unavailable");
  });
});
