import { createHash, createHmac, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import config from "@config";
import prisma from "@core/database/prisma";
import { EventBus } from "@shared/domain/event-bus/event-bus";
import { OutboxRelay } from "@core/outbox/outbox-relay";
import { PrismaOutboxRelayStore } from "@core/outbox/prisma-outbox-relay.store";
import { PrismaOutboxHandlerTracker } from "@core/outbox/outbox-handler-tracker";
import { VerificationResendHandler } from "@modules/auth/event-handlers/verification-resend.handler";
import { PrismaAuthRepository } from "@modules/auth/infrastructure/repositories/prisma-auth.repository";
import { VerificationEmailResendRequestedEvent } from "@shared/domain/events/user-events";
import type { ClaimedOutboxEvent } from "@core/outbox/outbox-relay-store.port";
import type { EmailService } from "@shared/services/email.service";

class VerificationResendOnlyStore extends PrismaOutboxRelayStore {
  constructor(private readonly eventId: string) {
    super();
  }

  override async claimBatch(
    owner: string,
    _batchSize: number,
    maxAttempts: number,
    leaseDurationSeconds: number,
  ): Promise<ClaimedOutboxEvent[]> {
    const now = new Date();
    const updated = await prisma.outboxEvent.updateMany({
      where: {
        id: this.eventId,
        publishedAt: null,
        deadLetteredAt: null,
        attempts: { lt: maxAttempts },
        OR: [
          { lockOwner: "test-isolation" },
          { leaseUntil: null },
          { leaseUntil: { lt: now } },
        ],
      },
      data: {
        lockOwner: owner,
        lockedAt: now,
        leaseUntil: new Date(now.getTime() + leaseDurationSeconds * 1000),
      },
    });
    if (updated.count === 0) return [];

    const row = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: this.eventId },
    });
    return [{
      id: row.id,
      eventName: row.eventName,
      aggregateId: row.aggregateId,
      payload: row.payload,
      attempts: row.attempts,
      occurredAt: row.occurredAt,
    }];
  }
}

const repository = new PrismaAuthRepository();
const handlerName = "VerificationResendHandler";

async function newResend() {
  const user = await repository.createUser({
    email: `verification-resend-recovery-${randomUUID()}@example.com`,
    firstName: "Resend",
    lastName: "Recovery",
    password: "test-hash",
  });
  const registrationEvent = await prisma.outboxEvent.findFirstOrThrow({
    where: { aggregateId: user.id, eventName: "UserRegistered" },
  });
  await prisma.outboxEvent.update({
    where: { id: registrationEvent.id },
    data: {
      lockOwner: "test-isolation",
      lockedAt: new Date(),
      leaseUntil: new Date(Date.now() + 60 * 60 * 1000),
    },
  });

  const event = new VerificationEmailResendRequestedEvent(user.id);
  const token = createHmac("sha256", config.JWT_PREAUTH_SECRET)
    .update(`verification-resend:v1:${user.id}:${event.requestId}`)
    .digest("hex");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await repository.persistVerificationEmailResend(
    user.id,
    tokenHash,
    new Date(event.occurredAt.getTime() + 15 * 60 * 1000),
    event,
  );

  const outboxEvent = await prisma.outboxEvent.findFirstOrThrow({
    where: {
      aggregateId: user.id,
      eventName: VerificationEmailResendRequestedEvent.eventName,
    },
  });
  await prisma.outboxEvent.update({
    where: { id: outboxEvent.id },
    data: {
      lockOwner: "test-isolation",
      lockedAt: new Date(),
      leaseUntil: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  return { user, event, tokenHash, outboxEvent };
}

function setup(eventId: string) {
  const emailService = {
    sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
  } as unknown as EmailService;
  const handler = new VerificationResendHandler(repository, emailService);
  const bus = new EventBus();
  bus.subscribe(
    VerificationEmailResendRequestedEvent.eventName,
    handlerName,
    handler.handle.bind(handler),
  );
  const tracker = new PrismaOutboxHandlerTracker();
  const relay = (owner: string) =>
    new OutboxRelay(new VerificationResendOnlyStore(eventId), tracker, bus, {
      owner,
      batchSize: 1,
      leaseDurationSeconds: 30,
      heartbeatIntervalMs: 1000,
    });
  return { emailService, relay };
}

async function trackedStatus(eventId: string) {
  const record = await prisma.outboxHandlerLog.findUnique({
    where: {
      outboxEventId_handlerName: {
        outboxEventId: eventId,
        handlerName,
      },
    },
  });
  return record?.status;
}

describe("verification resend outbox recovery (real PostgreSQL)", () => {
  it("reclaims an abandoned lease after relay restart", async () => {
    const { user, event, outboxEvent } = await newResend();
    const { emailService, relay } = setup(outboxEvent.id);
    await prisma.outboxEvent.update({
      where: { id: outboxEvent.id },
      data: {
        lockOwner: "dead-process",
        lockedAt: new Date(Date.now() - 70_000),
        leaseUntil: new Date(Date.now() - 60_000),
      },
    });

    await relay("replacement-process").pollOnce();

    const persisted = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: outboxEvent.id },
    });
    expect(persisted.publishedAt).toBeInstanceOf(Date);
    expect(persisted.deadLetteredAt).toBeNull();
    expect(await trackedStatus(outboxEvent.id)).toBe("SUCCESS");
    expect(emailService.sendVerificationEmail).toHaveBeenCalledTimes(1);
    expect(emailService.sendVerificationEmail).toHaveBeenCalledWith(
      { email: user.email, firstName: user.firstName },
      expect.stringContaining("/verify-email?token="),
      `verification-resend:${user.id}:${event.requestId}`,
    );
  });

  it("retries a queue outage and replays the same resend intent", async () => {
    const { user, event, tokenHash, outboxEvent } = await newResend();
    const { emailService, relay } = setup(outboxEvent.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerificationTokenExpiresAt: new Date(Date.now() - 60_000) },
    });
    vi.mocked(emailService.sendVerificationEmail).mockRejectedValue(
      new Error("Email queue outage"),
    );

    await relay("first-process").pollOnce();

    let persisted = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: outboxEvent.id },
    });
    expect(persisted).toMatchObject({
      attempts: 1,
      publishedAt: null,
      deadLetteredAt: null,
    });
    expect(await trackedStatus(outboxEvent.id)).toBe("FAILED");
    expect(emailService.sendVerificationEmail).toHaveBeenCalledTimes(3);

    await prisma.outboxEvent.update({
      where: { id: outboxEvent.id },
      data: { leaseUntil: new Date(Date.now() - 1000) },
    });
    vi.mocked(emailService.sendVerificationEmail).mockResolvedValue(undefined);
    await relay("replacement-process").pollOnce();

    persisted = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: outboxEvent.id },
    });
    expect(persisted.publishedAt).toBeInstanceOf(Date);
    expect(await trackedStatus(outboxEvent.id)).toBe("SUCCESS");
    expect(emailService.sendVerificationEmail).toHaveBeenCalledTimes(4);
    const call = vi.mocked(emailService.sendVerificationEmail).mock.calls[3];
    expect(call[0]).toEqual({ email: user.email, firstName: user.firstName });
    expect(call[2]).toBe(
      `verification-resend:${user.id}:${event.requestId}`,
    );
    expect(
      await repository.activateEmailVerificationToken(
        user.id,
        tokenHash,
        new Date(Date.now() + 15 * 60 * 1000),
      ),
    ).toBe(true);
  });
});
