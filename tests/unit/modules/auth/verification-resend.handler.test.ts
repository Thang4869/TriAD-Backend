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
  const activateEmailVerificationToken = vi.fn().mockResolvedValue(true);
  const sendVerificationEmail = vi.fn().mockResolvedValue(undefined);
  const handler = new VerificationResendHandler(
    { findUserById, activateEmailVerificationToken } as unknown as Pick<
      IAuthRepository,
      "findUserById" | "activateEmailVerificationToken"
    >,
    { sendVerificationEmail } as unknown as EmailService,
  );
  return {
    handler,
    findUserById,
    activateEmailVerificationToken,
    sendVerificationEmail,
  };
}

describe("VerificationResendHandler", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reconstructs a stable token and idempotency key when an event is replayed", async () => {
    const { handler, activateEmailVerificationToken, sendVerificationEmail } =
      createHandler();
    const event = new VerificationEmailResendRequestedEvent(user.id);

    await handler.handle(event);
    await handler.handle(event);

    expect(activateEmailVerificationToken).toHaveBeenCalledTimes(2);
    expect(
      vi.mocked(activateEmailVerificationToken).mock.calls[0][2],
    ).toBeInstanceOf(Date);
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

  it("does not enqueue superseded or unavailable resend events", async () => {
    const {
      handler,
      findUserById,
      activateEmailVerificationToken,
      sendVerificationEmail,
    } = createHandler();
    vi.mocked(activateEmailVerificationToken).mockResolvedValueOnce(false);

    await handler.handle(new VerificationEmailResendRequestedEvent(user.id));

    vi.mocked(findUserById).mockResolvedValueOnce(null);
    await handler.handle(new VerificationEmailResendRequestedEvent(user.id));

    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it("renews the token lifetime when an outbox event is delayed", async () => {
    const { handler, activateEmailVerificationToken, sendVerificationEmail } =
      createHandler();
    const event = new VerificationEmailResendRequestedEvent(user.id);
    Object.defineProperty(event, "occurredAt", {
      value: new Date(Date.now() - 16 * 60 * 1000),
    });

    await handler.handle(event);

    const expiresAt = vi.mocked(activateEmailVerificationToken).mock.calls[0][2];
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 14 * 60 * 1000);
    expect(sendVerificationEmail).toHaveBeenCalledTimes(1);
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
