import crypto from "crypto";
import config from "@config";
import { logger } from "@core/logger/winston";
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
      "sendSupportTicketCreated" | "sendSupportTicketReply"
    >,
    private readonly archiveRetentionDays = config.SUPPORT_TICKET_ARCHIVE_RETENTION_DAYS,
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

  async archiveExpiredTickets(now = new Date()) {
    const cutoff = new Date(
      now.getTime() - this.archiveRetentionDays * 24 * 60 * 60 * 1000,
    );
    return this.repository.client.supportTicket.updateMany({
      where: {
        status: { in: ["RESOLVED", "CLOSED", "REJECTED"] },
        resolvedAt: { lte: cutoff },
        archivedAt: null,
      },
      data: { archivedAt: now },
    });
  }

  async archiveCompletedTickets(now = new Date()) {
    const result = await this.repository.client.supportTicket.updateMany({
      where: {
        status: { in: ["RESOLVED", "CLOSED", "REJECTED"] },
        archivedAt: null,
      },
      data: { archivedAt: now },
    });
    return { archivedCount: result.count, archivedAt: now };
  }

  async archiveTicket(id: string) {
    const ticket = await this.get(id);
    if (!["RESOLVED", "CLOSED", "REJECTED"].includes(ticket.status)) {
      throw new ConflictError("Only completed support tickets can be archived");
    }
    if (ticket.archivedAt) {
      throw new ConflictError("Support ticket is already archived");
    }
    return this.repository.client.$transaction(async (tx) => {
      const archived = await tx.supportTicket.updateMany({
        where: {
          id,
          status: { in: ["RESOLVED", "CLOSED", "REJECTED"] },
          archivedAt: null,
        },
        data: { archivedAt: new Date() },
      });
      if (archived.count !== 1) {
        throw new ConflictError(
          "Support ticket changed before it could be archived",
        );
      }

      const updatedTicket = await tx.supportTicket.findUnique({
        where: { id },
        select: {
          id: true,
          ticketNumber: true,
          status: true,
          archivedAt: true,
        },
      });
      if (!updatedTicket) {
        throw new ResourceNotFoundError("Support request not found");
      }
      return updatedTicket;
    });
  }

  async restoreArchivedTicket(id: string) {
    const ticket = await this.get(id);
    if (!ticket.archivedAt) {
      throw new ConflictError("Support ticket is not archived");
    }

    return this.repository.client.$transaction(async (tx) => {
      const restored = await tx.supportTicket.updateMany({
        where: { id, archivedAt: ticket.archivedAt },
        data: { archivedAt: null, resolvedAt: new Date() },
      });
      if (restored.count !== 1) {
        throw new ConflictError(
          "Support ticket archive state changed before it could be restored",
        );
      }

      const updatedTicket = await tx.supportTicket.findUnique({
        where: { id },
        select: { id: true, ticketNumber: true, status: true, archivedAt: true },
      });
      if (!updatedTicket) {
        throw new ResourceNotFoundError("Support request not found");
      }
      return updatedTicket;
    });
  }

  async list(
    page: number,
    limit: number,
    status?: SupportTicketStatus,
    type?: SupportTicketType,
    search?: string,
    archived = false,
  ) {
    const normalizedSearch = search?.trim();
    const where = {
      archivedAt: archived ? { not: null } : null,
      ...(status ? { status } : {}),
      ...(type ? { type } : {}),
      ...(normalizedSearch
        ? {
            OR: [
              {
                ticketNumber: {
                  contains: normalizedSearch,
                  mode: "insensitive" as const,
                },
              },
              {
                requesterName: {
                  contains: normalizedSearch,
                  mode: "insensitive" as const,
                },
              },
              {
                requesterEmail: {
                  contains: normalizedSearch,
                  mode: "insensitive" as const,
                },
              },
              {
                requesterPhone: {
                  contains: normalizedSearch,
                  mode: "insensitive" as const,
                },
              },
              {
                relatedEmail: {
                  contains: normalizedSearch,
                  mode: "insensitive" as const,
                },
              },
              {
                subject: {
                  contains: normalizedSearch,
                  mode: "insensitive" as const,
                },
              },
            ],
          }
        : {}),
    };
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
            requesterPhone: true,
            relatedEmail: true,
            orderNumber: true,
            type: true,
            subject: true,
            status: true,
            createdAt: true,
            updatedAt: true,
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

  async summary() {
    const activeWhere = { archivedAt: null };
    const [total, archived, statusGroups, typeGroups] = await Promise.all([
      this.repository.client.supportTicket.count({ where: activeWhere }),
      this.repository.client.supportTicket.count({
        where: { archivedAt: { not: null } },
      }),
      this.repository.client.supportTicket.groupBy({
        by: ["status"],
        where: activeWhere,
        _count: { _all: true },
      }),
      this.repository.client.supportTicket.groupBy({
        by: ["type"],
        where: activeWhere,
        _count: { _all: true },
      }),
    ]);
    return {
      total,
      archived,
      byStatus: Object.fromEntries(
        statusGroups.map((group) => [group.status, group._count._all]),
      ),
      byType: Object.fromEntries(
        typeGroups.map((group) => [group.type, group._count._all]),
      ),
    };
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
    const ticket = await this.repository.client.supportTicket.findUnique({
      where: { id },
      select: {
        id: true,
        ticketNumber: true,
        subject: true,
        requesterName: true,
        requesterEmail: true,
        archivedAt: true,
      },
    });
    if (!ticket) throw new ResourceNotFoundError("Support request not found");
    if (ticket.archivedAt) {
      throw new ConflictError("Restore the archived ticket before replying");
    }

    const message = await this.repository.client.$transaction(async (tx) => {
      const eligible = await tx.supportTicket.updateMany({
        where: { id, archivedAt: null },
        data: { updatedAt: new Date() },
      });
      if (eligible.count !== 1) {
        throw new ConflictError("Restore the archived ticket before replying");
      }

      return tx.supportTicketMessage.create({
        data: {
          ticketId: id,
          authorId,
          authorName,
          body: body.trim(),
          isInternal,
        },
        select: { id: true },
      });
    });

    let emailSent = false;
    if (!isInternal) {
      try {
        await this.emailService.sendSupportTicketReply(
          { email: ticket.requesterEmail, name: ticket.requesterName },
          { ticketNumber: ticket.ticketNumber, subject: ticket.subject },
          { body: body.trim() },
          `support-ticket-reply-${message.id}`,
        );
        emailSent = true;
      } catch (error) {
        logger.warn("Support reply saved but email enqueue failed", {
          ticketId: id,
          messageId: message.id,
          error: error instanceof Error ? error.message : "unknown",
        });
      }
    }

    return { ...(await this.get(id)), emailSent };
  }

  async updateStatus(
    id: string,
    status: SupportTicketStatus,
    assignedToId?: string,
  ) {
    const currentTicket = await this.get(id);
    if (currentTicket.archivedAt) {
      throw new ConflictError(
        "Restore the archived ticket before updating its status",
      );
    }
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
    const terminal = ["RESOLVED", "CLOSED", "REJECTED"].includes(status);
    return this.repository.client.$transaction(async (tx) => {
      const updated = await tx.supportTicket.updateMany({
        where: { id, archivedAt: null },
        data: {
          status,
          resolvedAt: terminal ? new Date() : null,
          ...(assignedToId ? { assignedToId } : {}),
        },
      });
      if (updated.count !== 1) {
        throw new ConflictError(
          "Support ticket was archived or changed before its status could be updated",
        );
      }

      const ticket = await tx.supportTicket.findUnique({
        where: { id },
        select: {
          id: true,
          ticketNumber: true,
          status: true,
          assignedToId: true,
          resolvedAt: true,
          archivedAt: true,
          updatedAt: true,
        },
      });
      if (!ticket) throw new ResourceNotFoundError("Support request not found");
      return ticket;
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
      const claimed = await tx.supportTicket.updateMany({
        where: {
          id,
          type: "ACCOUNT_RECOVERY",
          status: "APPROVED",
          relatedEmail: ticket.relatedEmail,
        },
        data: {
          status: "RESOLVED",
          resolvedAt: new Date(),
          archivedAt: null,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictError(
          "Account-recovery approval changed before the account could be restored",
        );
      }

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
      const updated = await tx.user.updateMany({
        where: {
          id: user.id,
          role: user.role,
          deletedAt: null,
          isSuspended: false,
        },
        data: {
          role: enabled ? "SUPPORT" : "USER",
          tokenVersion: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new ConflictError(
          "User access changed before support-agent permissions could be updated",
        );
      }

      const updatedUser = await tx.user.findUnique({
        where: { id: user.id },
        select: { id: true, email: true, role: true },
      });
      if (!updatedUser) {
        throw new ResourceNotFoundError("Eligible user not found");
      }

      await tx.refreshToken.deleteMany({ where: { userId: user.id } });
      return updatedUser;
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
