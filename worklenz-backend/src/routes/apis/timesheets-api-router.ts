import express from "express";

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

export default timesheetsApiRouter;
