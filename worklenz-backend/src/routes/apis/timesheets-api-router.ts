import express from "express";

import TimesheetApprovalsController from "../../controllers/timesheet-approvals-controller";
import TimesheetApproversController from "../../controllers/timesheet-approvers-controller";
import TimesheetsController from "../../controllers/timesheets-controller";
import safeControllerFunction from "../../shared/safe-controller-function";
import { requireFeature } from "../../shared/entitlements/gates";

const timesheetsApiRouter = express.Router();

// Reads work whenever the org has timesheets turned on. Only the approval actions (submit, recall)
// are Business-gated (timesheet_approvals); logging time stays on its own routes and tiers.
timesheetsApiRouter.get("/me/capabilities", safeControllerFunction(TimesheetsController.getCapabilities));
timesheetsApiRouter.get("/my", safeControllerFunction(TimesheetsController.getMyWeek));
timesheetsApiRouter.post("/my/:week/submit", requireFeature("timesheet_approvals"), safeControllerFunction(TimesheetsController.submit));
timesheetsApiRouter.post("/my/:week/recall", requireFeature("timesheet_approvals"), safeControllerFunction(TimesheetsController.recall));
// Cell saves are time logging, not an approval action: no Business gate. The week lock and the checks run per cell.
timesheetsApiRouter.put("/my/:week/cells", safeControllerFunction(TimesheetsController.saveCells));
// One entry at a time, for the drawer. Time logging too: own entries only, checked in the service.
timesheetsApiRouter.post("/my/entries", safeControllerFunction(TimesheetsController.createEntry));
timesheetsApiRouter.patch("/my/entries/:id", safeControllerFunction(TimesheetsController.updateEntry));
timesheetsApiRouter.delete("/my/entries/:id", safeControllerFunction(TimesheetsController.deleteEntry));

// The approver side. Every route is Business-gated; who may act on which week is checked in the service.
const approvals = express.Router();
approvals.get("/", safeControllerFunction(TimesheetApprovalsController.getQueue));
approvals.get("/pending-count", safeControllerFunction(TimesheetApprovalsController.getPendingCount));
approvals.post("/bulk-approve", safeControllerFunction(TimesheetApprovalsController.bulkApprove));
approvals.post("/remind", safeControllerFunction(TimesheetApprovalsController.remind));
approvals.get("/:id", safeControllerFunction(TimesheetApprovalsController.getDetail));
approvals.post("/:id/approve", safeControllerFunction(TimesheetApprovalsController.approve));
approvals.post("/:id/reject", safeControllerFunction(TimesheetApprovalsController.reject));
approvals.post("/:id/reopen", safeControllerFunction(TimesheetApprovalsController.reopen));
timesheetsApiRouter.use("/approvals", requireFeature("timesheet_approvals"), approvals);

// Optional approvers. Business-gated too; whose approvers the caller manages is checked in the service.
const approvers = express.Router();
approvers.get("/", safeControllerFunction(TimesheetApproversController.getApprovers));
approvers.post("/:userId", safeControllerFunction(TimesheetApproversController.add));
approvers.delete("/:userId/:approverUserId", safeControllerFunction(TimesheetApproversController.remove));
timesheetsApiRouter.use("/approvers", requireFeature("timesheet_approvals"), approvers);

export default timesheetsApiRouter;
