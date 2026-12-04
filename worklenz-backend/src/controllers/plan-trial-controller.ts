import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import { PlanTrialService } from "../services/plan-trial-service";
import { applyPlanDowngrade } from "../services/plan-downgrade-service";
import { emitOrgEntitlementsUpdated } from "../shared/entitlements/entitlements-events";
import { log_error } from "../shared/utils";

export default class PlanTrialController extends WorklenzControllerBase {
  /**
   * Check if user can start a trial for Business plan
   * GET /api/plans/business/trial/eligibility
   */
  @HandleExceptions()
  public static async checkBusinessTrialEligibility(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const userId = req.user?.owner_id || req.user?.id;

    const organizationId = req.user?.organization_id;
    if (!userId || !organizationId) {
      return res.status(401).send(new ServerResponse(false, null, "Unauthorized"));
    }

    try {
      const trialInfo = await PlanTrialService.getBusinessTrialOffer(userId, organizationId);
      return res.status(200).send(new ServerResponse(true, trialInfo));
    } catch (error) {
      return res.status(500).send(new ServerResponse(false, null, "Failed to check trial eligibility"));
    }
  }

  /**
   * Start Business plan trial
   * POST /api/plans/business/trial
   */
  @HandleExceptions()
  public static async startBusinessTrial(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const userId = req.user?.owner_id || req.user?.id;
    const organizationId = req.user?.organization_id;

    if (!userId || !organizationId) {
      return res.status(401).send(new ServerResponse(false, null, "Unauthorized"));
    }

    try {
      const result = await PlanTrialService.startBusinessTrialOffer(userId, organizationId);

      if (!result.done) {
        return res.status(400).send(result);
      }

      // The trial raises the seat limit. The reconciliation job retries if this fails.
      try {
        await applyPlanDowngrade(userId, "trial_started");
      } catch (error) {
        log_error(error);
      }
      try {
        await emitOrgEntitlementsUpdated(userId, "trial_started");
      } catch (error) {
        log_error(error);
      }

      // Log analytics event
      PlanTrialController.logTrialStartEvent(userId, "BUSINESS_LARGE");

      return res.status(200).send(result);
    } catch (error) {
      return res.status(500).send(new ServerResponse(false, null, "Failed to start trial"));
    }
  }

  /**
   * Get active plan trial status
   * GET /api/plans/trial/status
   */
  @HandleExceptions()
  public static async getTrialStatus(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const userId = req.user?.owner_id || req.user?.id;

    if (!userId) {
      return res.status(401).send(new ServerResponse(false, null, "Unauthorized"));
    }

    try {
      const activeTrial = await PlanTrialService.getActivePlanTrial(userId);

      return res.status(200).send(new ServerResponse(true, {
        has_active_trial: !!activeTrial,
        trial_info: activeTrial
      }));
    } catch (error) {
      return res.status(500).send(new ServerResponse(false, null, "Failed to get trial status"));
    }
  }

  /**
   * Cancel active plan trial
   * POST /api/plans/trial/cancel
   */
  @HandleExceptions()
  public static async cancelTrial(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const userId = req.user?.id;
    const { reason } = req.body;

    if (!userId) {
      return res.status(401).send(new ServerResponse(false, null, "Unauthorized"));
    }

    try {
      const result = await PlanTrialService.cancelPlanTrial(userId, reason);

      if (result.done) {
        try {
          await emitOrgEntitlementsUpdated(userId, "trial_cancelled");
        } catch (error) {
          log_error(error);
        }
        // Log analytics event
        this.logTrialCancelEvent(userId, reason);
      }

      return res.status(result.done ? 200 : 400).send(result);
    } catch (error) {
      return res.status(500).send(new ServerResponse(false, null, "Failed to cancel trial"));
    }
  }

  /**
   * Convert trial to paid subscription (called after successful Paddle checkout)
   * POST /api/plans/trial/convert
   */
  @HandleExceptions()
  public static async convertTrial(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const userId = req.user?.id;
    const { trial_id } = req.body;

    if (!userId || !trial_id) {
      return res.status(400).send(new ServerResponse(false, null, "Invalid request"));
    }

    try {
      const result = await PlanTrialService.convertTrialToPaid(userId, trial_id);

      if (result.done) {
        // Log analytics event
        this.logTrialConversionEvent(userId, trial_id);
      }

      return res.status(result.done ? 200 : 400).send(result);
    } catch (error) {
      return res.status(500).send(new ServerResponse(false, null, "Failed to convert trial"));
    }
  }

  /**
   * Mark the post-trial end screen as seen for the organization owner
   * POST /api/v1/plan-trial/mark-end-screen-seen
   */
  @HandleExceptions()
  public static async markEndScreenSeen(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const userId = req.user?.owner_id || req.user?.id;
    const trialId = typeof req.body?.trial_id === "string" ? req.body.trial_id : undefined;

    if (!userId) {
      return res.status(401).send(new ServerResponse(false, null, "Unauthorized"));
    }

    const result = await PlanTrialService.markEndScreenSeen(userId, trialId);
    return res.status(result.done ? 200 : 400).send(result);
  }

  /**
   * Get trial conversion statistics (admin only)
   * GET /api/plans/trial/stats
   */
  @HandleExceptions()
  public static async getTrialStats(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const isAdmin = req.user?.is_admin;

    if (!isAdmin) {
      return res.status(403).send(new ServerResponse(false, null, "Admin access required"));
    }

    try {
      const { plan } = req.query;
      const stats = await PlanTrialService.getTrialConversionStats(plan as string);

      return res.status(200).send(new ServerResponse(true, stats));
    } catch (error) {
      return res.status(500).send(new ServerResponse(false, null, "Failed to get trial statistics"));
    }
  }

  // Analytics helper methods
  private static logTrialStartEvent(userId: string, planName: string): void {
    try {      // Log to database for analytics
      this.logTrialEvent(userId, "trial_started", { plan_name: planName });
    } catch (error) {
      // Don't fail the request if analytics fails
      console.error("Failed to log trial start event:", error);
    }
  }

  private static logTrialCancelEvent(userId: string, reason?: string): void {
    try {
      // Log to database for analytics
      this.logTrialEvent(userId, "trial_cancelled", {
        reason: reason || "Not specified"
      });
    } catch (error) {
      console.error("Failed to log trial cancel event:", error);
    }
  }

  private static logTrialConversionEvent(userId: string, trialId: string): void {
    try {
      // Log to database for analytics
      this.logTrialEvent(userId, "trial_converted", {
        trial_id: trialId
      });
    } catch (error) {
      console.error("Failed to log trial conversion event:", error);
    }
  }

  /**
   * Log trial events to database for analytics
   */
  private static async logTrialEvent(userId: string, eventType: string, metadata: any): Promise<void> {
    try {
      // You can create a dedicated analytics events table or use existing activity logs
      // For now, just log to console with structured format for analysis
      const analyticsEvent = {
        user_id: userId,
        event_type: eventType,
        event_category: "plan_trial",
        metadata,
        timestamp: new Date().toISOString(),
        source: "backend"
      };
    } catch (error) {
      console.error("Failed to log trial analytics event:", error);
    }
  }
}
