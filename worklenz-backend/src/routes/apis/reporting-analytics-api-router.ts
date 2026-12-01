import express from "express";
import safeControllerFunction from "../../shared/safe-controller-function";
import analyticsProjectAccessMiddleware from "../../middlewares/analytics-project-access";
import { withLastUpdated } from "../../redis/analytics-cache";
import { ServerResponse } from "../../models/server-response";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import VelocityController from "../../controllers/reporting-analytics/velocity-controller";
import CfdController from "../../controllers/reporting-analytics/cfd-controller";
import TimeInStatusController from "../../controllers/reporting-analytics/time-in-status-controller";
import ProjectHealthController from "../../controllers/reporting-analytics/project-health-controller";
import PlannedVsActualTasksController from "../../controllers/reporting-analytics/planned-vs-actual-tasks-controller";
import PlannedVsActualMilestonesController from "../../controllers/reporting-analytics/planned-vs-actual-milestones-controller";
import UtilizationController from "../../controllers/reporting-analytics/utilization-controller";
import TimeReportController from "../../controllers/reporting-analytics/time-report-controller";
import BudgetTrackingController from "../../controllers/reporting-analytics/budget-tracking-controller";
import AnalyticsTemplatesController from "../../controllers/reporting-analytics/analytics-templates-controller";
import AnalyticsSchedulesController from "../../controllers/reporting-analytics/analytics-schedules-controller";
import { requireFeature } from "../../shared/entitlements/gates";

import {
  viewFinanceValidator,
  viewReportsValidator,
} from "../../middlewares/validators/organization-permission-validator";
import { analyticsScheduleWriteRateLimiter } from "../../middlewares/analytics-schedule-rate-limiter";
import { isFinanceAnalyticsReportKind } from "../../shared/reporting-analytics.constants";

const router = express.Router();

/** View reports + paid plan — same gate as classic reporting. */
const requireAnalyticsAccess = viewReportsValidator;

/**
 * Create/update schedules for finance report kinds must match live report gates
 * (View finance + finance_module). Updates that omit report_kind are still
 * re-checked in AnalyticsSchedulesController / service against the stored kind;
 * the cron also revalidates owner entitlements before each send.
 */
const requireFinanceGatesForFinanceScheduleBody = (
  req: IWorkLenzRequest,
  res: IWorkLenzResponse,
  next: express.NextFunction
): void => {
  const kind = req.body?.report_kind;
  if (typeof kind !== "string" || !isFinanceAnalyticsReportKind(kind)) {
    next();
    return;
  }
  void viewFinanceValidator(req, res, (err?: unknown) => {
    if (err) {
      next(err);
      return;
    }
    requireFeature("finance_module")(req, res, next);
  });
};

router.get(
  "/meta",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(async (req: IWorkLenzRequest, res: IWorkLenzResponse) => {
    const projectIds =
      (req as IWorkLenzRequest & { analyticsAccessibleProjectIds?: string[] })
        .analyticsAccessibleProjectIds ?? [];

    return res.status(200).send(
      new ServerResponse(
        true,
        withLastUpdated({
          accessible_project_count: projectIds.length,
          reports: [
            "dashboards",
            "velocity",
            "cumulative-flow",
            "sla",
            "time-in-status",
            "project-health",
            "planned-vs-actual-tasks",
            "planned-vs-actual-milestones",
            "utilization",
            "time-report",
            "budget-tracking",
          ],
        })
      )
    );
  })
);

// —— Velocity (Business / advanced_reporting) ——
// POST preferred: Select All can include hundreds of project UUIDs (GET URL/header limits).
router.post(
  "/velocity/series",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(VelocityController.getSeries)
);
router.get(
  "/velocity/series",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(VelocityController.getSeries)
);

router.post(
  "/velocity/export/excel",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(VelocityController.exportExcel)
);

// —— Cumulative Flow (Business / advanced_reporting) ——
router.post(
  "/cfd/series",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(CfdController.getSeries)
);
router.get(
  "/cfd/series",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(CfdController.getSeries)
);

router.post(
  "/cfd/export/csv",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(CfdController.exportCsv)
);

// —— Time in Status (Business / advanced_reporting) ——
router.post(
  "/time-in-status/series",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(TimeInStatusController.getSeries)
);
router.get(
  "/time-in-status/series",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(TimeInStatusController.getSeries)
);

router.get(
  "/time-in-status/filter-options",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(TimeInStatusController.getFilterOptions)
);

router.post(
  "/time-in-status/export/csv",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(TimeInStatusController.exportCsv)
);

// —— Project Health ——
router.post(
  "/project-health/series",
  requireAnalyticsAccess,
  viewFinanceValidator,
  requireFeature("finance_module"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(ProjectHealthController.getSeries)
);
router.get(
  "/project-health/series",
  requireAnalyticsAccess,
  viewFinanceValidator,
  requireFeature("finance_module"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(ProjectHealthController.getSeries)
);

router.post(
  "/project-health/export/csv",
  requireAnalyticsAccess,
  viewFinanceValidator,
  requireFeature("finance_module"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(ProjectHealthController.exportCsv)
);

// —— Planned vs Actual: Tasks ——
router.post(
  "/planned-vs-actual-tasks/series",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(PlannedVsActualTasksController.getSeries)
);
router.get(
  "/planned-vs-actual-tasks/series",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(PlannedVsActualTasksController.getSeries)
);

router.post(
  "/planned-vs-actual-tasks/export/csv",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(PlannedVsActualTasksController.exportCsv)
);

// —— Planned vs Actual: Milestones ——
// POST preferred: Select All can include hundreds of project UUIDs (GET URL/header limits).
router.post(
  "/planned-vs-actual-milestones/series",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(PlannedVsActualMilestonesController.getSeries)
);

router.get(
  "/planned-vs-actual-milestones/series",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(PlannedVsActualMilestonesController.getSeries)
);

router.post(
  "/planned-vs-actual-milestones/export/csv",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(PlannedVsActualMilestonesController.exportCsv)
);

// —— Utilization (capacity = working hours, logged = logged time) ——
router.post(
  "/utilization/series",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(UtilizationController.getSeries)
);
router.get(
  "/utilization/series",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(UtilizationController.getSeries)
);

router.post(
  "/utilization/export/csv",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(UtilizationController.exportCsv)
);

// —— Time Report (logged vs estimated + billable split) ——
router.post(
  "/time-report/series",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(TimeReportController.getSeries)
);
router.get(
  "/time-report/series",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(TimeReportController.getSeries)
);

router.post(
  "/time-report/export/csv",
  requireAnalyticsAccess,
  analyticsProjectAccessMiddleware,
  safeControllerFunction(TimeReportController.exportCsv)
);

// —— Budget Tracking (budget vs spent by project) ——
router.post(
  "/budget-tracking/series",
  requireAnalyticsAccess,
  viewFinanceValidator,
  requireFeature("finance_module"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(BudgetTrackingController.getSeries)
);
router.get(
  "/budget-tracking/series",
  requireAnalyticsAccess,
  viewFinanceValidator,
  requireFeature("finance_module"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(BudgetTrackingController.getSeries)
);

router.post(
  "/budget-tracking/export/csv",
  requireAnalyticsAccess,
  viewFinanceValidator,
  requireFeature("finance_module"),
  analyticsProjectAccessMiddleware,
  safeControllerFunction(BudgetTrackingController.exportCsv)
);

// —— Report templates ——
router.get(
  "/templates",
  requireAnalyticsAccess,
  safeControllerFunction(AnalyticsTemplatesController.list)
);

router.post(
  "/templates",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  safeControllerFunction(AnalyticsTemplatesController.create)
);

router.patch(
  "/templates/:id",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  safeControllerFunction(AnalyticsTemplatesController.rename)
);

router.delete(
  "/templates/:id",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  safeControllerFunction(AnalyticsTemplatesController.remove)
);

router.post(
  "/templates/:id/default",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  safeControllerFunction(AnalyticsTemplatesController.setDefault)
);

router.post(
  "/templates/:id/share",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  safeControllerFunction(AnalyticsTemplatesController.setShare)
);

// —— Report schedules (email cadence; live export at send time) ——
router.get(
  "/schedules",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  safeControllerFunction(AnalyticsSchedulesController.list)
);

router.get(
  "/schedules/by-report",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  safeControllerFunction(AnalyticsSchedulesController.getByReport)
);

router.post(
  "/schedules",
  analyticsScheduleWriteRateLimiter,
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  requireFinanceGatesForFinanceScheduleBody,
  safeControllerFunction(AnalyticsSchedulesController.upsert)
);

router.patch(
  "/schedules/:id",
  analyticsScheduleWriteRateLimiter,
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  requireFinanceGatesForFinanceScheduleBody,
  safeControllerFunction(AnalyticsSchedulesController.update)
);

router.post(
  "/schedules/:id/pause",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  safeControllerFunction(AnalyticsSchedulesController.setPaused)
);

router.delete(
  "/schedules/:id",
  requireAnalyticsAccess,
  requireFeature("advanced_reporting"),
  safeControllerFunction(AnalyticsSchedulesController.remove)
);

export default router;
