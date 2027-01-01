import db from "../config/db";
import { ServerResponse } from "../models/server-response";
import WorklenzControllerBase from "../controllers/worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import { sanitizeCommentContent, sanitizePlainText, sanitizeRichTextDescription, log_error } from "../shared/utils";
import { NotificationsService } from "../services/notifications/notifications.service";
import { sendProjectComment } from "../shared/email-notifications";
import { HTML_TAG_REGEXP, LOG_DESCRIPTIONS, WorklenzColorCodes } from "../shared/constants";
import { getBaseUrl } from "../cron_jobs/helpers";
import { I18nHelper } from "../shared/i18n-helper";
import safeControllerFunction from "../shared/safe-controller-function";
import type { IWorkLenzRequest } from "../interfaces/worklenz-request";
import type { IWorkLenzResponse } from "../interfaces/worklenz-response";
import idParamValidator from "../middlewares/validators/id-param-validator";
import teamOwnerOrAdminValidator from "../middlewares/validators/team-owner-or-admin-validator";
import { generateProjectKey } from "../utils/generate-project-key";
import {
  createPresignedUrlWithClient,
  getProjectFileStorageKey,
  getPublicUrl,
  uploadBuffer,
} from "../shared/storage";

export {
  db,
  ServerResponse,
  WorklenzControllerBase,
  HandleExceptions,
  sanitizeCommentContent,
  sanitizePlainText,
  sanitizeRichTextDescription,
  log_error,
  NotificationsService,
  sendProjectComment,
  HTML_TAG_REGEXP,
  LOG_DESCRIPTIONS,
  WorklenzColorCodes,
  getBaseUrl,
  I18nHelper,
  safeControllerFunction,
  idParamValidator,
  teamOwnerOrAdminValidator,
  generateProjectKey,
  createPresignedUrlWithClient,
  getProjectFileStorageKey,
  getPublicUrl,
  uploadBuffer,
  IWorkLenzRequest,
  IWorkLenzResponse,
};

export { encodeCsv } from "../shared/csv-utils";
export { default as SqlHelper } from "../shared/sql-helpers";
export { default as ReportingAllTasksController } from "../controllers/reporting/reporting-all-tasks-controller";
export { default as ReportingMembersController } from "../controllers/reporting/reporting-members-controller";
export { default as ReportingAllocationController } from "../controllers/reporting/reporting-allocation-controller";
export { sendEmailEnhanced } from "../shared/email";
export { getOrganizationLogoUrl } from "../shared/email-templates";
export {
  registerPrivateExtensions,
  type IAppSumoService,
  type IAppSumoLtdEntitlementService,
  type IAppSumoMigrationService,
  type ISignupEmailDomainPolicy,
  type IPrivateExtensionsRegistration,
} from "../shared/private-extensions";
export { applyInvoicePayment } from "../services/client-portal-v2/invoice-payment.service";
export {
  createTimeLog,
  updateTimeLog,
  deleteTimeLog,
} from "../services/task-work-log.service";
/** Time log functions queue their audit entries on the client: flush after COMMIT, discard otherwise. */
export {
  discardPendingAuditMirrors,
  flushPendingAuditMirrors,
} from "../services/activity-logs/activity-logs.service";
export { createProjectFromCustomTemplate } from "../services/create-project-from-template.service";
export { canUseFeature, type FeatureKey } from "../shared/entitlements";
export { teamCanUseFeature } from "../shared/entitlements/gates";
export {
  registerInvoicePaymentLockProvider,
  type IInvoicePaymentLockProvider,
  type InvoicePaymentLockInfo,
} from "../shared/invoice-payment-lock";
export { hasTeamAdminPrivileges } from "../shared/team-permissions";
