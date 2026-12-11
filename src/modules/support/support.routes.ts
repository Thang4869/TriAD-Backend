import { Router } from "express";
import { authMiddleware, supportController } from "@/container";
import { requireRole, requireAdmin } from "@shared/middlewares/rbac.middleware";

const publicRouter = Router();
publicRouter.post("/tickets", supportController.create);
publicRouter.post("/tickets/lookup", supportController.lookup);
publicRouter.post("/tickets/reply", supportController.publicReply);

const staffRouter = Router();
staffRouter.use(authMiddleware, requireRole("ADMIN", "SUPPORT"));
staffRouter.get("/summary", supportController.summary);
staffRouter.get("/", supportController.list);
staffRouter.put("/agents", requireAdmin, supportController.setAgentAccess);
staffRouter.patch(
  "/archive-completed",
  requireAdmin,
  supportController.archiveCompletedTickets,
);
staffRouter.get("/:id", supportController.get);
staffRouter.post("/:id/messages", supportController.staffReply);
staffRouter.patch("/:id/status", supportController.updateStatus);
staffRouter.patch("/:id/archive", supportController.archiveTicket);
staffRouter.patch(
  "/:id/restore-archive",
  supportController.restoreArchivedTicket,
);
staffRouter.post(
  "/:id/restore-account",
  requireAdmin,
  supportController.restoreAccount,
);

export {
  publicRouter as publicSupportRoutes,
  staffRouter as staffSupportRoutes,
};
