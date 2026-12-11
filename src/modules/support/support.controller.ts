import type { Request, Response } from "express";
import { z } from "zod";
import { AuthorizationError } from "@shared/errors/application-error";
import { asyncHandler } from "@shared/utils/async-handler";
import { sendCreated, sendSuccess } from "@shared/utils/api-response";
import { AuditService } from "@modules/admin/audit/application/audit.service";
import { SupportService } from "./support.service";

const createSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254),
    phone: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().max(30).optional(),
    ),
    type: z.enum([
      "ACCOUNT_RECOVERY",
      "ORDER_REFUND",
      "RETURN",
      "VOUCHER",
      "OTHER",
    ]),
    subject: z.string().trim().min(5).max(160),
    description: z.string().trim().min(20).max(5000),
    relatedEmail: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().email().max(254).optional(),
    ),
    orderNumber: z.string().trim().max(80).optional(),
  })
  .superRefine((input, ctx) => {
    if (input.type === "ACCOUNT_RECOVERY" && !input.relatedEmail)
      ctx.addIssue({
        code: "custom",
        path: ["relatedEmail"],
        message: "Account email is required for recovery requests",
      });
  });
const lookupSchema = z.object({
  ticketNumber: z.string().min(8).max(40),
  accessToken: z.string().min(32).max(128),
});
const publicReplySchema = lookupSchema.extend({
  body: z.string().trim().min(2).max(4000),
});
const staffReplySchema = z.object({
  body: z.string().trim().min(2).max(4000),
  isInternal: z.boolean().default(false),
});
const listQuerySchema = z.object({
  status: z
    .enum([
      "OPEN",
      "IN_PROGRESS",
      "WAITING_FOR_USER",
      "APPROVED",
      "REJECTED",
      "RESOLVED",
      "CLOSED",
    ])
    .optional(),
  type: z
    .enum(["ACCOUNT_RECOVERY", "ORDER_REFUND", "RETURN", "VOUCHER", "OTHER"])
    .optional(),
  search: z.string().trim().max(120).optional(),
  archived: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
});
const agentAccessSchema = z.object({
  email: z.string().email().max(254),
  enabled: z.boolean(),
});
const statusSchema = z.object({
  status: z.enum([
    "OPEN",
    "IN_PROGRESS",
    "WAITING_FOR_USER",
    "APPROVED",
    "REJECTED",
    "RESOLVED",
    "CLOSED",
  ]),
  assignedToId: z.string().optional(),
});

export class SupportController {
  constructor(
    private readonly service: SupportService,
    private readonly audit: AuditService,
  ) {}
  create = asyncHandler(async (req: Request, res: Response) =>
    sendCreated(
      res,
      await this.service.create(createSchema.parse(req.body)),
      "Support request created. Save the access token; it is shown only once.",
    ),
  );
  lookup = asyncHandler(async (req: Request, res: Response) => {
    const input = lookupSchema.parse(req.body);
    sendSuccess(
      res,
      await this.service.lookup(input.ticketNumber, input.accessToken),
    );
  });
  publicReply = asyncHandler(async (req: Request, res: Response) => {
    const input = publicReplySchema.parse(req.body);
    sendSuccess(
      res,
      await this.service.publicReply(
        input.ticketNumber,
        input.accessToken,
        input.body,
      ),
    );
  });
  list = asyncHandler(async (req: Request, res: Response) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const filters = listQuerySchema.parse({
      status: req.query.status,
      type: req.query.type,
      search: req.query.search,
      archived: req.query.archived,
    });
    sendSuccess(
      res,
      await this.service.list(
        page,
        limit,
        filters.status,
        filters.type,
        filters.search,
        filters.archived,
      ),
    );
  });
  summary = asyncHandler(async (_req: Request, res: Response) => {
    sendSuccess(res, await this.service.summary());
  });
  get = asyncHandler(async (req: Request, res: Response) =>
    sendSuccess(res, await this.service.get(req.params.id)),
  );
  staffReply = asyncHandler(async (req: Request, res: Response) => {
    const input = staffReplySchema.parse(req.body);
    const actor = req.user as { id: string; email: string };
    const result = await this.audit.recordMutation(
      req,
      {
        action: "SUPPORT_TICKET_REPLY",
        targetType: "SUPPORT_TICKET",
        targetId: req.params.id,
        metadata: {
          reason: input.isInternal ? "internal_note" : "public_reply",
        },
      },
      () =>
        this.service.staffReply(
          req.params.id,
          actor.id,
          actor.email,
          input.body,
          input.isInternal,
        ),
    );
    sendSuccess(res, result);
  });
  updateStatus = asyncHandler(async (req: Request, res: Response) => {
    const input = statusSchema.parse(req.body);
    const actor = req.user as { role: string };
    if (
      ["APPROVED", "REJECTED"].includes(input.status) &&
      actor.role !== "ADMIN"
    )
      throw new AuthorizationError(
        "Only administrators can approve or reject sensitive support requests",
      );
    const result = await this.audit.recordMutation(
      req,
      {
        action: "SUPPORT_TICKET_STATUS",
        targetType: "SUPPORT_TICKET",
        targetId: req.params.id,
        metadata: { newStatus: input.status },
      },
      () =>
        this.service.updateStatus(
          req.params.id,
          input.status,
          input.assignedToId,
        ),
    );
    sendSuccess(res, result);
  });
  setAgentAccess = asyncHandler(async (req: Request, res: Response) => {
    const actor = req.user as { role: string };
    if (actor.role !== "ADMIN")
      throw new AuthorizationError(
        "Only administrators can manage support agents",
      );
    const input = agentAccessSchema.parse(req.body);
    const result = await this.audit.recordMutation(
      req,
      {
        action: "SUPPORT_AGENT_ACCESS",
        targetType: "USER",
        metadata: { enabled: input.enabled },
      },
      () => this.service.setAgentAccess(input.email, input.enabled),
    );
    sendSuccess(res, result);
  });
  archiveCompletedTickets = asyncHandler(
    async (req: Request, res: Response) => {
      const result = await this.audit.recordMutation(
        req,
        {
          action: "SUPPORT_TICKETS_ARCHIVE_BULK",
          targetType: "SUPPORT_TICKET",
          metadata: { scope: "completed_unarchived_tickets" },
        },
        () => this.service.archiveCompletedTickets(),
      );
      sendSuccess(res, result, "Completed support tickets archived");
    },
  );
  archiveTicket = asyncHandler(async (req: Request, res: Response) => {
    const result = await this.audit.recordMutation(
      req,
      {
        action: "SUPPORT_TICKET_ARCHIVE",
        targetType: "SUPPORT_TICKET",
        targetId: req.params.id,
      },
      () => this.service.archiveTicket(req.params.id),
    );
    sendSuccess(res, result, "Support ticket archived");
  });
  restoreArchivedTicket = asyncHandler(async (req: Request, res: Response) => {
    const result = await this.audit.recordMutation(
      req,
      {
        action: "SUPPORT_TICKET_ARCHIVE_RESTORE",
        targetType: "SUPPORT_TICKET",
        targetId: req.params.id,
      },
      () => this.service.restoreArchivedTicket(req.params.id),
    );
    sendSuccess(res, result, "Support ticket restored from archive");
  });
  restoreAccount = asyncHandler(async (req: Request, res: Response) => {
    const result = await this.audit.recordMutation(
      req,
      {
        action: "SUPPORT_ACCOUNT_RESTORE",
        targetType: "SUPPORT_TICKET",
        targetId: req.params.id,
      },
      () => this.service.restoreAccount(req.params.id),
    );
    sendSuccess(
      res,
      result,
      "Account restored after approved recovery request",
    );
  });
}
