import type { Request, Response } from "express";
import { asyncHandler } from "@shared/utils/async-handler";
import { sendSuccess } from "@shared/utils/api-response";
import { AdminUsersService } from "./admin-users.service";
import { AuditService } from "../audit/application/audit.service";

export class AdminUsersController {
  constructor(
    private readonly service: AdminUsersService,
    private readonly audit: AuditService,
  ) {}

  list = asyncHandler(async (req: Request, res: Response) => {
    const query = req.query as Record<string, string | undefined>;
    sendSuccess(
      res,
      await this.service.list({
        page: Number(query.page ?? 1),
        limit: Number(query.limit ?? 20),
        search: query.search,
        status: query.status as
          "ACTIVE" | "LOCKED" | "DELETED" | "ALL" | undefined,
      }),
    );
  });

  get = asyncHandler(async (req: Request, res: Response) => {
    sendSuccess(res, await this.service.get(req.params.id));
  });

  setLocked = asyncHandler(async (req: Request, res: Response) => {
    const actorId = (req.user as { id: string }).id;
    const locked = req.body.locked as boolean;
    const user = await this.audit.recordMutation(
      req,
      {
        action: locked ? "USER_LOCK" : "USER_UNLOCK",
        targetType: "USER",
        targetId: req.params.id,
        metadata: { newStatus: locked ? "LOCKED" : "ACTIVE" },
      },
      () => this.service.setLocked(actorId, req.params.id, locked),
    );
    sendSuccess(res, user, locked ? "User locked" : "User unlocked");
  });

  softDelete = asyncHandler(async (req: Request, res: Response) => {
    const actorId = (req.user as { id: string }).id;
    const user = await this.audit.recordMutation(
      req,
      {
        action: "USER_SOFT_DELETE",
        targetType: "USER",
        targetId: req.params.id,
        metadata: { newStatus: "DELETED" },
      },
      () => this.service.softDelete(actorId, req.params.id),
    );
    sendSuccess(res, user, "User deleted");
  });

  restore = asyncHandler(async (req: Request, res: Response) => {
    const user = await this.audit.recordMutation(
      req,
      {
        action: "USER_RESTORE",
        targetType: "USER",
        targetId: req.params.id,
        metadata: { newStatus: "ACTIVE" },
      },
      () => this.service.restore(req.params.id),
    );
    sendSuccess(res, user, "User restored");
  });

  revokeSessions = asyncHandler(async (req: Request, res: Response) => {
    const actorId = (req.user as { id: string }).id;
    const result = await this.audit.recordMutation(
      req,
      {
        action: "USER_REVOKE_SESSIONS",
        targetType: "USER",
        targetId: req.params.id,
      },
      () => this.service.revokeSessions(actorId, req.params.id),
    );
    sendSuccess(res, result, "User sessions revoked");
  });
}
