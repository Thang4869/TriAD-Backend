import { describe, it, expect, vi, beforeEach } from "vitest";
import { EmailQueuePort } from "@shared/application/ports/email-queue.port";
vi.mock("@core/circuit-breaker/circuit-breaker", () => ({
  withCircuitBreaker: vi.fn((fn) => fn),
  withRetry: vi.fn((fn) => fn()),
}));

import { EmailService } from "@shared/services/email.service";

vi.mock("@core/logger/winston", () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}));
import { logger } from "@core/logger/winston";
function createEmailQueue(): EmailQueuePort {
  return {
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
}
describe("EmailService", () => {
  beforeEach(() => vi.clearAllMocks());

  describe("sendOrderConfirmation", () => {
    it("enqueue job đúng template và map items sang name/quantity/price", async () => {
      const emailQueue = createEmailQueue();
      const service = new EmailService(emailQueue);

      const items = [{ productName: "Item A", quantity: 2, price: 50 }];

      await service.sendOrderConfirmation(
        { email: "a@test.com" },
        { orderNumber: "ORD-1", total: 100 },
        items,
      );

      expect(emailQueue.enqueue).toHaveBeenCalledWith(
        "order-confirmation",
        expect.objectContaining({
          to: "a@test.com",
          template: "order-confirmation",
          data: expect.objectContaining({
            items: [{ name: "Item A", quantity: 2, price: 50 }],
          }),
        }),
        {
          idempotencyKey: undefined,
        },
      );
    });

    it("throws và log error khi enqueue order confirmation thất bại", async () => {
      const emailQueue = createEmailQueue();

      vi.mocked(emailQueue.enqueue).mockRejectedValueOnce(
        new Error("queue down"),
      );

      const service = new EmailService(emailQueue);

      await expect(
        service.sendOrderConfirmation(
          { email: "a@test.com" },
          { orderNumber: "ORD-1", total: 100 },
          [],
        ),
      ).rejects.toThrow("queue down");

      expect(logger.error).toHaveBeenCalled();
    }, 10000);
  });

  describe("sendSupportTicketCreated", () => {
    it("queues a support confirmation email without including the secret access token", async () => {
      const queue = createEmailQueue();
      const service = new EmailService(queue);
      await service.sendSupportTicketCreated(
        { email: "a@test.com", name: "A" },
        { ticketNumber: "SUP-2026-ABCD1234" },
        "support-ticket-created-ticket-1",
      );
      expect(queue.enqueue).toHaveBeenCalledWith(
        "support-ticket-created",
        expect.objectContaining({
          to: "a@test.com",
          template: "support-ticket-created",
          data: { name: "A", ticketNumber: "SUP-2026-ABCD1234" },
        }),
        { idempotencyKey: "support-ticket-created-ticket-1" },
      );
    });
  });

  describe("sendSupportTicketReply", () => {
    it("queues the public staff response to the ticket requester", async () => {
      const queue = createEmailQueue();
      const service = new EmailService(queue);
      await service.sendSupportTicketReply(
        { email: "customer@test.com", name: "Customer" },
        { ticketNumber: "SUP-2026-ABCD1234", subject: "Account help" },
        { body: "We have reviewed your request." },
        "support-ticket-reply-message-1",
      );
      expect(queue.enqueue).toHaveBeenCalledWith(
        "support-ticket-reply",
        expect.objectContaining({
          to: "customer@test.com",
          template: "support-ticket-reply",
          data: {
            name: "Customer",
            ticketNumber: "SUP-2026-ABCD1234",
            ticketSubject: "Account help",
            replyBody: "We have reviewed your request.",
          },
        }),
        { idempotencyKey: "support-ticket-reply-message-1" },
      );
    });
  });
  describe("sendVerificationEmail", () => {
    it("forwards stable idempotency key for durable outbox delivery", async () => {
      const queue = createEmailQueue();
      const service = new EmailService(queue);
      await service.sendVerificationEmail(
        { email: "a@test.com", firstName: "A" },
        "https://app.com/verify?token=abc",
        "registration-verification-user-1",
      );
      expect(queue.enqueue).toHaveBeenCalledWith(
        "verify-email",
        expect.any(Object),
        { idempotencyKey: "registration-verification-user-1" },
      );
    });

    it("enqueue job verify-email với đúng data", async () => {
      const emailQueue = createEmailQueue();
      const service = new EmailService(emailQueue);

      await service.sendVerificationEmail(
        { email: "a@test.com", firstName: "A" },
        "https://app.com/verify?token=abc",
      );

      expect(emailQueue.enqueue).toHaveBeenCalledWith(
        "verify-email",
        expect.objectContaining({
          to: "a@test.com",
          data: {
            name: "A",
            verifyUrl: "https://app.com/verify?token=abc",
          },
        }),
        {
          idempotencyKey: undefined,
        },
      );
    });

    it("throws và log error khi enqueue verification email thất bại", async () => {
      const emailQueue = createEmailQueue();

      vi.mocked(emailQueue.enqueue).mockRejectedValueOnce(
        new Error("queue down"),
      );

      const service = new EmailService(emailQueue);

      await expect(
        service.sendVerificationEmail(
          { email: "a@test.com", firstName: "A" },
          "url",
        ),
      ).rejects.toThrow("queue down");

      expect(logger.error).toHaveBeenCalled();
    }, 10000);
  });
});
