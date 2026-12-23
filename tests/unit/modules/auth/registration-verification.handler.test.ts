import { describe, expect, it, vi, beforeEach } from "vitest";
import crypto from "node:crypto";
import { UserRegisteredEvent } from "@shared/domain/events/user-events";
import { RegistrationVerificationHandler } from "@modules/auth/event-handlers/registration-verification.handler";
import type { IAuthRepository } from "@modules/auth/application/ports/auth.repository.port";
import type { EmailService } from "@shared/services/email.service";

const user = {
  id: "user-1",
  email: "person@example.com",
  firstName: "Person",
  isVerified: false,
  isSuspended: false,
  deletedAt: null,
};

function createHandler() {
  const findUserById = vi.fn().mockResolvedValue(user);
  const issueEmailVerificationToken = vi.fn().mockResolvedValue(true);
  const sendVerificationEmail = vi.fn().mockResolvedValue(undefined);
  const handler = new RegistrationVerificationHandler(
    {
      findUserById,
      issueEmailVerificationToken,
    } as unknown as Pick<
      IAuthRepository,
      "findUserById" | "issueEmailVerificationToken"
    >,
    { sendVerificationEmail } as unknown as EmailService,
  );
  return {
    handler,
    findUserById,
    issueEmailVerificationToken,
    sendVerificationEmail,
  };
}

describe("RegistrationVerificationHandler", () => {
  beforeEach(() => vi.clearAllMocks());

  it("derives a stable token digest for a replayed registration event", async () => {
    const {
      handler,
      issueEmailVerificationToken,
      sendVerificationEmail,
    } = createHandler();
    const event = new UserRegisteredEvent(user.id, user.email);

    await handler.handle(event);
    await handler.handle(event);

    expect(issueEmailVerificationToken).toHaveBeenCalledTimes(2);
    const firstCall = vi.mocked(issueEmailVerificationToken).mock.calls[0];
    const secondCall = vi.mocked(issueEmailVerificationToken).mock.calls[1];
    expect(firstCall[0]).toBe(user.id);
    expect(firstCall[1]).toMatch(/^[a-f0-9]{64}$/);
    expect(firstCall[1]).toBe(secondCall[1]);
    expect(firstCall[2]).toBeInstanceOf(Date);
    expect(firstCall[3]).toBe("INITIAL");
    const firstUrl = vi.mocked(sendVerificationEmail).mock.calls[0][1];
    expect(firstUrl).toEqual(vi.mocked(sendVerificationEmail).mock.calls[1][1]);
    const rawToken = new URL(firstUrl).searchParams.get("token");
    expect(rawToken).toBeTruthy();
    expect(crypto.createHash("sha256").update(rawToken!).digest("hex")).toBe(
      firstCall[1],
    );
    expect(sendVerificationEmail).toHaveBeenCalledWith(
      { email: user.email, firstName: user.firstName },
      firstUrl,
      "registration-verification-user-1",
    );
  });

  it("does not send an obsolete registration link when a resend already owns the token", async () => {
    const { handler, issueEmailVerificationToken, sendVerificationEmail } =
      createHandler();
    vi.mocked(issueEmailVerificationToken).mockResolvedValueOnce(false);

    await handler.handle(new UserRegisteredEvent(user.id, user.email));

    expect(issueEmailVerificationToken).toHaveBeenCalledOnce();
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it("skips verified, suspended, deleted, and missing users", async () => {
    const { handler, findUserById, issueEmailVerificationToken, sendVerificationEmail } =
      createHandler();
    vi.mocked(findUserById)
      .mockResolvedValueOnce({ ...user, isVerified: true } as never)
      .mockResolvedValueOnce({ ...user, isSuspended: true } as never)
      .mockResolvedValueOnce({ ...user, deletedAt: new Date() } as never)
      .mockResolvedValueOnce(null);

    const event = new UserRegisteredEvent(user.id, user.email);
    await handler.handle(event);
    await handler.handle(event);
    await handler.handle(event);
    await handler.handle(event);

    expect(issueEmailVerificationToken).not.toHaveBeenCalled();
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it("propagates persistence failures so the outbox can retry", async () => {
    const { handler, issueEmailVerificationToken, sendVerificationEmail } =
      createHandler();
    vi.mocked(issueEmailVerificationToken).mockRejectedValueOnce(
      new Error("database unavailable"),
    );

    await expect(
      handler.handle(new UserRegisteredEvent(user.id, user.email)),
    ).rejects.toThrow("database unavailable");
    expect(sendVerificationEmail).not.toHaveBeenCalled();
  });

  it("propagates email queue failures after the deterministic token is persisted", async () => {
    const { handler, issueEmailVerificationToken, sendVerificationEmail } =
      createHandler();
    vi.mocked(sendVerificationEmail).mockRejectedValueOnce(
      new Error("queue unavailable"),
    );
    const event = new UserRegisteredEvent(user.id, user.email);

    await expect(handler.handle(event)).rejects.toThrow("queue unavailable");
    await expect(handler.handle(event)).resolves.toBeUndefined();

    expect(issueEmailVerificationToken).toHaveBeenCalledTimes(2);
    expect(
      vi.mocked(issueEmailVerificationToken).mock.calls[0][1],
    ).toBe(vi.mocked(issueEmailVerificationToken).mock.calls[1][1]);
  });
});
