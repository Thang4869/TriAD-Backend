import { Router } from "express";
import {
  authMiddleware,
  auditDeniedAdminAttempt,
  adminUsersController,
} from "@/container";
import { requireAdmin } from "@shared/middlewares/rbac.middleware";
import { validate } from "@shared/middlewares/validation.middleware";
import { z } from "zod";

const router = Router();
router.use(
  authMiddleware,
  auditDeniedAdminAttempt("ADMIN_USER_MANAGEMENT"),
  requireAdmin,
);

const querySchema = z.object({
  query: z.object({
    page: z
      .string()
      .default("1")
      .transform(Number)
      .pipe(z.number().int().min(1)),
    limit: z
      .string()
      .default("20")
      .transform(Number)
      .pipe(z.number().int().min(1).max(100)),
    search: z.string().max(120).optional(),
    status: z.enum(["ACTIVE", "LOCKED", "DELETED", "ALL"]).default("ALL"),
  }),
});
const lockSchema = z.object({ body: z.object({ locked: z.boolean() }) });

router.get("/", validate(querySchema), adminUsersController.list);
router.get("/:id", adminUsersController.get);
router.patch(
  "/:id/status",
  validate(lockSchema),
  adminUsersController.setLocked,
);
router.post("/:id/delete", adminUsersController.softDelete);
router.post("/:id/restore", adminUsersController.restore);
router.post("/:id/revoke-sessions", adminUsersController.revokeSessions);

export { router as adminUsersRoutes };
