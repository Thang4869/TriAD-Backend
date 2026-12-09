import crypto from "crypto";
import type { EmailService } from "@shared/services/email.service";
import type { SupportRepository } from "@modules/support/application/ports/support.repository.port";
import {
  ConflictError,
  ResourceNotFoundError,
  ValidationError,
} from "@shared/errors/application-error";

export type SupportTicketType =
  "ACCOUNT_RECOVERY" | "ORDER_REFUND" | "RETURN" | "VOUCHER" | "OTHER";
export type SupportTicketStatus =
  | "OPEN"
  | "IN_PROGRESS"
  | "WAITING_FOR_USER"
  | "APPROVED"
  | "REJECTED"
  | "RESOLVED"
  | "CLOSED";
const hashToken = (value: string) =>
  crypto.createHash("sha256").update(value).digest("hex");

export class SupportService {
  constructor(
    private readonly repository: SupportRepository,
    private readonly emailService: Pick<
      EmailService,
      "sendSupportTicketCreated"
    >,
  ) {}
  async create(input: {
    name: string;
    email: string;
    phone?: string;
    type: SupportTicketType;
    subject: string;
    description: string;
    relatedEmail?: string;
    orderNumber?: string;
  }) {
    const accessToken = crypto.randomBytes(32).toString("base64url");
    const ticketNumber = `SUP-${new Date().getFullYear()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const ticket = await this.repository.client.supportTicket.create({
      data: {
        ticketNumber,
        requesterName: input.name.trim(),
        requesterEmail: input.email.trim().toLowerCase(),
        requesterPhone: input.phone?.trim() || null,
        type: input.type,
        subject: input.subject.trim(),
        description: input.description.trim(),
        relatedEmail: input.relatedEmail?.trim().toLowerCase() || null,
        orderNumber: input.orderNumber?.trim() || null,
        accessTokenHash: hashToken(accessToken),
        messages: {
          create: {
            authorName: input.name.trim(),
            body: input.description.trim(),
          },
        },
      },
      select: { id: true, ticketNumber: true, status: true, createdAt: true },
    });
    let emailSent = false;
    try {
      await this.emailService.sendSupportTicketCreated(
        { email: input.email.trim().toLowerCase(), name: input.name.trim() },
        { ticketNumber },
        `support-ticket-created-${ticket.id}`,
      );
      emailSent = true;
    } catch {
      // Ticket creation remains successful when the email queue is temporarily unavailable.
    }
    return { ...ticket, accessToken, emailSent };
  }

  async lookup(ticketNumber: string, accessToken: string) {
    const ticket = await this.repository.client.supportTicket.findUnique({
      where: { ticketNumber: ticketNumber.trim().toUpperCase() },
      include: {
        messages: {
          where: { isInternal: false },
          orderBy: { createdAt: "asc" },
          select: { id: true, authorName: true, body: true, createdAt: true },
        },
      },
    });
    if (!ticket || !this.matchesToken(ticket.accessTokenHash, accessToken))
      throw new ResourceNotFoundError("Support request not found");
    const { accessTokenHash: _secret, ...safeTicket } = ticket;
    return safeTicket;
  }

  async publicReply(ticketNumber: string, accessToken: string, body: string) {
    const ticket = await this.repository.client.supportTicket.findUnique({
      where: { ticketNumber: ticketNumber.trim().toUpperCase() },
      select: {
        id: true,
        accessTokenHash: true,
        status: true,
        requesterName: true,
      },
    });
    if (!ticket || !this.matchesToken(ticket.accessTokenHash, accessToken))
      throw new ResourceNotFoundError("Support request not found");
    const terminalStatuses: SupportTicketStatus[] = [
      "CLOSED",
      "RESOLVED",
      "REJECTED",
    ];
    if (terminalStatuses.includes(ticket.status))
      throw new ConflictError("This support request is closed");

    await this.repository.client.$transaction(async (tx) => {
      const reopened = await tx.supportTicket.updateMany({
        where: {
          id: ticket.id,
          status: { notIn: [...terminalStatuses] },
        },
        data: { status: "OPEN" },
      });
      if (reopened.count !== 1)
        throw new ConflictError("This support request is closed");

      await tx.supportTicketMessage.create({
        data: {
          ticketId: ticket.id,
          authorName: ticket.requesterName,
          body: body.trim(),
        },
      });
    });
    return { ticketNumber };
  }

  list(page: number, limit: number, status?: SupportTicketStatus) {
    const where = status ? { status } : {};
    return this.repository.client
      .$transaction([
        this.repository.client.supportTicket.findMany({
          where,
          orderBy: { createdAt: "desc" },
          skip: (page - 1) * limit,
          take: limit,
          select: {
            id: true,
            ticketNumber: true,
            requesterName: true,
            requesterEmail: true,
            type: true,
            subject: true,
            status: true,
            createdAt: true,
            assignedToId: true,
          },
        }),
        this.repository.client.supportTicket.count({ where }),
      ])
      .then(([tickets, total]) => ({
        tickets,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      }));
  }

  async get(id: string) {
    const ticket = await this.repository.client.supportTicket.findUnique({
      where: { id },
      include: { messages: { orderBy: { createdAt: "asc" } } },
    });
    if (!ticket) throw new ResourceNotFoundError("Support request not found");
    const { accessTokenHash: _secret, ...safeTicket } = ticket;
    return safeTicket;
  }

  async staffReply(
    id: string,
    authorId: string,
    authorName: string,
    body: string,
    isInternal: boolean,
  ) {
    await this.get(id);
    await this.repository.client.supportTicketMessage.create({
      data: {
        ticketId: id,
        authorId,
        authorName,
        body: body.trim(),
        isInternal,
      },
    });
    return this.get(id);
  }

  async updateStatus(
    id: string,
    status: SupportTicketStatus,
    assignedToId?: string,
  ) {
    await this.get(id);
    if (assignedToId) {
      const assignee = await this.repository.client.user.findUnique({
        where: { id: assignedToId },
        select: { role: true, deletedAt: true, isSuspended: true },
      });
      if (
        !assignee ||
        !["ADMIN", "SUPPORT"].includes(assignee.role) ||
        assignee.deletedAt ||
        assignee.isSuspended
      )
        throw new ValidationError(
          "Assignee must be an active support agent or administrator",
        );
    }
    return this.repository.client.supportTicket.update({
      where: { id },
      data: { status, ...(assignedToId ? { assignedToId } : {}) },
      select: {
        id: true,
        ticketNumber: true,
        status: true,
        assignedToId: true,
        updatedAt: true,
      },
    });
  }

  async restoreAccount(id: string) {
    const ticket = await this.repository.client.supportTicket.findUnique({
      where: { id },
    });
    if (
      !ticket ||
      ticket.type !== "ACCOUNT_RECOVERY" ||
      ticket.status !== "APPROVED" ||
      !ticket.relatedEmail
    )
      throw new ConflictError(
        "An approved account-recovery request is required",
      );
    return this.repository.client.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { email: ticket.relatedEmail! },
      });
      if (!user || !user.deletedAt)
        throw new ResourceNotFoundError("Deleted account not found");
      const restored = await tx.user.update({
        where: { id: user.id },
        data: {
          deletedAt: null,
          isSuspended: false,
          tokenVersion: { increment: 1 },
        },
        select: { id: true, email: true, deletedAt: true, isSuspended: true },
      });
      await tx.refreshToken.deleteMany({ where: { userId: user.id } });
      await tx.supportTicket.update({
        where: { id },
        data: { status: "RESOLVED" },
      });
      return { user: restored, ticketNumber: ticket.ticketNumber };
    });
  }

  async setAgentAccess(email: string, enabled: boolean) {
    const user = await this.repository.client.user.findUnique({
      where: { email: email.trim().toLowerCase() },
      select: {
        id: true,
        email: true,
        role: true,
        deletedAt: true,
        isSuspended: true,
      },
    });
    if (!user || user.role === "ADMIN")
      throw new ResourceNotFoundError("Eligible user not found");
    if (user.deletedAt || user.isSuspended)
      throw new ConflictError(
        "A locked or deleted account cannot be a support agent",
      );
    if (enabled && user.role !== "USER" && user.role !== "SUPPORT")
      throw new ConflictError("User role cannot be changed to support");
    if (!enabled && user.role !== "SUPPORT")
      throw new ConflictError("User is not a support agent");
    return this.repository.client.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: user.id },
        data: {
          role: enabled ? "SUPPORT" : "USER",
          tokenVersion: { increment: 1 },
        },
        select: { id: true, email: true, role: true },
      });
      await tx.refreshToken.deleteMany({ where: { userId: user.id } });
      return updated;
    });
  }

  private matchesToken(expectedHash: string, token: string) {
    const actual = Buffer.from(hashToken(token));
    const expected = Buffer.from(expectedHash);
    return (
      actual.length === expected.length &&
      crypto.timingSafeEqual(actual, expected)
    );
  }
}
