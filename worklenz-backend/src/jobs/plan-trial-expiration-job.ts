import { CronJob } from "cron";
import db from "../config/db";
import { PlanTrialService } from "../services/plan-trial-service";
import { sendEmail } from "../shared/email";
import { emitOrgEntitlementsUpdated } from "../shared/entitlements/entitlements-events";
import { log_error } from "../shared/utils";

// Check hourly so short reminder windows are not missed.
const TIME = "0 * * * *";

export type TrialReminderStage =
  | "day_7"
  | "day_11"
  | "day_13"
  | "final_6h"
  | "day_15_grace";

export const TRIAL_REMINDER_STAGES: TrialReminderStage[] = [
  "day_7",
  "day_11",
  "day_13",
  "final_6h",
  "day_15_grace",
];

export interface ITrialReminderCandidate {
  id: string;
  user_id: string;
  email: string;
  user_name?: string | null;
  plan_name?: string | null;
  trial_end_date: Date | string;
  hours_remaining?: number;
  sent_reminder_stages?: string[];
  is_upgraded?: boolean;
  downgrade_grace_ends_at?: Date | string | null;
}

export interface ITrialEmailPayload {
  to: string;
  subject: string;
  template?: keyof typeof TrialEmailTemplates;
  html?: string;
  data?: Record<string, unknown>;
}

const log = (value: any) => console.log("plan-trial-expiration-job:", value);

let isRunning = false;

function renderSimpleTemplate(template: string, data: Record<string, unknown> = {}): string {
  let rendered = template;
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) continue;
    rendered = rendered.split(`{{${key}}}`).join(String(value ?? ""));
  }
  const features = Array.isArray(data.businessFeatures) ? data.businessFeatures : [];
  rendered = rendered.replace(
    /\{\{#each businessFeatures\}\}([\s\S]*?)\{\{\/each\}\}/g,
    (_match, itemTpl: string) =>
      features.map((item) => itemTpl.split("{{this}}").join(String(item))).join("")
  );
  return rendered;
}

/**
 * Send trial-related email via the shared email service.
 */
export async function sendTrialEmail(emailData: ITrialEmailPayload): Promise<string | null> {
  const html =
    emailData.html ??
    renderSimpleTemplate(
      TrialEmailTemplates[emailData.template ?? "trial-reminder"] ?? TrialEmailTemplates["trial-reminder"],
      emailData.data
    );

  return sendEmail({
    to: [emailData.to],
    subject: emailData.subject,
    html,
  });
}

/** FRONTEND_URL may be a list of origins, with or without a scheme. */
function buildUpgradeUrl(): string {
  const origin = (process.env.FRONTEND_URL || "").split(",")[0].trim().replace(/\/+$/, "");
  const base = !origin || /^https?:\/\//.test(origin) ? origin : `https://${origin}`;
  return `${base}/worklenz/admin-center/billing?upgrade=true`;
}

function buildStageEmailPayload(
  trial: ITrialReminderCandidate,
  stage: TrialReminderStage
): ITrialEmailPayload {
  const planName = trial.plan_name || "Business";
  const hoursRemaining = Math.max(0, Math.round(Number(trial.hours_remaining ?? 0)));
  const upgradeUrl = buildUpgradeUrl();
  const graceEndsAt = trial.downgrade_grace_ends_at ? new Date(trial.downgrade_grace_ends_at) : null;
  const graceNotice = graceEndsAt && graceEndsAt.getTime() > Date.now()
    ? `Your workspace exceeds your current plan's seat limit. You have until ${graceEndsAt.toLocaleDateString()} to select retained members or upgrade.`
    : "";

  let subject: string;
  let template: keyof typeof TrialEmailTemplates;

  switch (stage) {
    case "final_6h":
      subject = `Your ${planName} trial expires in ${hoursRemaining} hours`;
      template = "trial-final-reminder";
      break;
    case "day_13":
      subject = `Your ${planName} trial expires tomorrow`;
      template = "trial-day-reminder";
      break;
    case "day_15_grace":
      subject = `Your ${planName} trial has ended${graceNotice ? " — action required" : ""}`;
      template = "trial-grace-reminder";
      break;
    case "day_11":
      subject = `Your ${planName} trial ends in 3 days`;
      template = "trial-reminder";
      break;
    case "day_7":
    default:
      subject = `Your ${planName} trial is halfway through`;
      template = "trial-reminder";
      break;
  }

  return {
    to: trial.email,
    subject,
    template,
    data: {
      userName: trial.user_name || "there",
      planName,
      hoursRemaining,
      expirationDate: new Date(trial.trial_end_date).toLocaleDateString(),
      upgradeUrl,
      graceNotice,
      businessFeatures: [
        "Client Portal Access",
        "Project Finance Management",
        "Advanced Analytics & Reports",
        "Resource Management Tools",
        "Full Gantt Charts",
        "Project Health Monitoring",
      ],
    },
  };
}

/**
 * Idempotently sends a trial reminder email for `stage`, recording the stage in
 * `licensing_plan_trials.sent_reminder_stages` and skipping upgraded organizations.
 */
export async function processTrialReminderStage(
  trial: ITrialReminderCandidate,
  stage: TrialReminderStage
): Promise<boolean> {
  if (!trial?.id || !trial?.email) return false;
  if (trial.is_upgraded) return false;
  if (Array.isArray(trial.sent_reminder_stages) && trial.sent_reminder_stages.includes(stage)) {
    return false;
  }

  // Earlier stages are claimed too: once a later reminder goes out they are out of date.
  const claimedStages = TRIAL_REMINDER_STAGES
    .slice(0, TRIAL_REMINDER_STAGES.indexOf(stage) + 1)
    .filter(item => !trial.sent_reminder_stages?.includes(item));

  // Atomically claim the stage so concurrent or repeated runs never double-send.
  const claim = await db.query(
    `UPDATE licensing_plan_trials pt
     SET sent_reminder_stages = COALESCE(pt.sent_reminder_stages, '[]'::jsonb) || $2::jsonb,
         updated_at = NOW()
     FROM organizations o
     WHERE pt.id = $1
       AND o.user_id = pt.user_id
       -- The trial may have left the window while earlier emails were sending.
       AND ${getStageWindowSql(stage)}
       AND COALESCE(pt.converted_to_paid, FALSE) IS FALSE
       AND COALESCE(o.business_plan_override, FALSE) IS FALSE
       AND NOT EXISTS (
         SELECT 1
         FROM licensing_user_subscriptions lus
         WHERE lus.user_id = pt.user_id
           AND lus.active IS TRUE
           AND COALESCE(lus.status, '') IN ('active', 'trialing')
       )
       AND NOT (COALESCE(pt.sent_reminder_stages, '[]'::jsonb) ? $3)
     RETURNING pt.id`,
    [trial.id, JSON.stringify(claimedStages), stage]
  );

  if (!claim.rows.length) {
    return false;
  }

  const payload = buildStageEmailPayload(trial, stage);
  try {
    const messageId = await sendTrialEmail(payload);
    if (!messageId) throw new Error("Trial reminder email was not accepted by the provider");
    return true;
  } catch (error) {
    await db.query(
      `UPDATE licensing_plan_trials
       SET sent_reminder_stages = COALESCE(sent_reminder_stages, '[]'::jsonb) - $2::text[],
           updated_at = NOW()
       WHERE id = $1`,
      [trial.id, claimedStages]
    );
    throw error;
  }
}

/** SQL condition on `pt` for trials that are still due this stage. */
function getStageWindowSql(stage: TrialReminderStage): string {
  switch (stage) {
    case "day_7":
      return `pt.is_active = TRUE AND pt.trial_start_date <= NOW() - INTERVAL '7 days' AND pt.trial_end_date > NOW()`;
    case "day_11":
      return `pt.is_active = TRUE AND pt.trial_end_date > NOW() AND pt.trial_end_date <= NOW() + INTERVAL '3 days'`;
    case "day_13":
      return `pt.is_active = TRUE AND pt.trial_end_date > NOW() AND pt.trial_end_date <= NOW() + INTERVAL '24 hours'`;
    case "final_6h":
      return `pt.is_active = TRUE AND pt.trial_end_date > NOW() AND pt.trial_end_date <= NOW() + INTERVAL '6 hours'`;
    case "day_15_grace":
      return `pt.is_active = FALSE AND pt.trial_end_date <= NOW() AND pt.trial_end_date >= NOW() - INTERVAL '2 days' AND pt.cancellation_reason IS NULL`;
  }
}

async function getTrialsForStage(stage: TrialReminderStage): Promise<ITrialReminderCandidate[]> {
  const result = await db.query(
    `SELECT
       pt.id,
       pt.user_id,
       pt.trial_end_date,
       pt.sent_reminder_stages,
       o.downgrade_grace_ends_at,
       u.email,
       u.name AS user_name,
       lpt.display_name AS plan_name,
       GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (pt.trial_end_date - NOW())) / 3600)) AS hours_remaining
     FROM licensing_plan_trials pt
     JOIN users u ON u.id = pt.user_id
     JOIN organizations o ON o.user_id = pt.user_id
     JOIN licensing_plan_tiers lpt ON lpt.id = pt.plan_tier_id
     WHERE ${getStageWindowSql(stage)}
       AND COALESCE(pt.converted_to_paid, FALSE) IS FALSE
       AND COALESCE(o.business_plan_override, FALSE) IS FALSE
       AND u.is_deleted IS NOT TRUE
       AND NOT (COALESCE(pt.sent_reminder_stages, '[]'::jsonb) ? $1)
       AND NOT EXISTS (
         SELECT 1
         FROM licensing_user_subscriptions lus
         WHERE lus.user_id = pt.user_id
           AND lus.active IS TRUE
           AND COALESCE(lus.status, '') IN ('active', 'trialing')
       )`,
    [stage]
  );

  return result.rows;
}

async function onPlanTrialExpirationTick(): Promise<void> {
  if (isRunning) {
    log("Job is already running, skipping...");
    return;
  }

  isRunning = true;
  const startTime = Date.now();

  try {
    log("Starting plan trial expiration job...");

    // 1. Expire overdue trials
    const expiredOwnerIds = await PlanTrialService.expireOverdueTrialsWithOwners();
    log(`Expired ${expiredOwnerIds.length} overdue plan trials`);

    for (const ownerId of expiredOwnerIds) {
      await emitOrgEntitlementsUpdated(ownerId, "trial_expired");
    }

    // 2. Send stage-based reminder emails idempotently
    // Most urgent first, so a trial matching several windows gets one email.
    for (const stage of [...TRIAL_REMINDER_STAGES].reverse()) {
      const candidates = await getTrialsForStage(stage);
      let sentCount = 0;
      for (const trial of candidates) {
        try {
          if (await processTrialReminderStage(trial, stage)) {
            sentCount += 1;
          }
        } catch (err) {
          log_error(err);
        }
      }
      if (sentCount > 0) {
        log(`Sent ${sentCount} trial reminder email(s) for stage ${stage}`);
      }
    }

    const duration = Date.now() - startTime;
    log(`Plan trial expiration job completed in ${duration}ms`);
  } catch (error) {
    log_error(error);
    log(`Plan trial expiration job failed: ${error}`);
  } finally {
    isRunning = false;
  }
}

/**
 * Export function to start the plan trial expiration job
 */
export function startPlanTrialExpirationJob() {
  log("(cron) Plan trial expiration job ready.");
  const job = new CronJob(
    TIME,
    () => void onPlanTrialExpirationTick(),
    () => log("(cron) Plan trial expiration job successfully executed."),
    true
  );
  job.start();
}

/**
 * Manual execution for testing
 */
export async function runPlanTrialExpirationJob(): Promise<void> {
  await onPlanTrialExpirationTick();
}

/**
 * Get job status
 */
export function getPlanTrialJobStatus(): { isRunning: boolean } {
  return { isRunning };
}

// Email templates
export const TrialEmailTemplates = {
  "trial-reminder": `
    <h2>Your {{planName}} trial expires soon</h2>
    <p>Hi {{userName}},</p>
    <p>Your {{planName}} trial will expire in {{hoursRemaining}} hours on {{expirationDate}}.</p>
    <p>During your trial, you've had access to premium features including:</p>
    <ul>
      {{#each businessFeatures}}
      <li>{{this}}</li>
      {{/each}}
    </ul>
    <p>Don't lose access to these powerful features!</p>
    <a href="{{upgradeUrl}}" style="background: #1890ff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px;">
      Upgrade Now
    </a>
  `,

  "trial-day-reminder": `
    <h2>Your {{planName}} trial expires tomorrow</h2>
    <p>Hi {{userName}},</p>
    <p>This is a friendly reminder that your {{planName}} trial expires tomorrow ({{expirationDate}}).</p>
    <p>To continue using premium features, upgrade now:</p>
    <a href="{{upgradeUrl}}" style="background: #1890ff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px;">
      Upgrade to {{planName}}
    </a>
  `,

  "trial-final-reminder": `
    <h2>⏰ Your {{planName}} trial expires in {{hoursRemaining}} hours</h2>
    <p>Hi {{userName}},</p>
    <p><strong>This is your final reminder</strong> - your {{planName}} trial expires today!</p>
    <p>Upgrade now to keep your premium features:</p>
    <a href="{{upgradeUrl}}" style="background: #ff4d4f; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px;">
      Upgrade Before Expiration
    </a>
  `,

  "trial-grace-reminder": `
    <h2>Your {{planName}} trial has ended</h2>
    <p>Hi {{userName}},</p>
    <p>Your {{planName}} trial ended on {{expirationDate}}. {{graceNotice}}</p>
    <a href="{{upgradeUrl}}" style="background: #1890ff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px;">
      Manage Plan & Members
    </a>
  `,
};
