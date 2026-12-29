import db from "../../config/db";
import { IO } from "../../shared/io";
import { getEmailConfigurationErrors } from "../../shared/email";
import {
  sendTimesheetApprovedEmail,
  sendTimesheetApproverDigestEmail,
  sendTimesheetRejectedEmail,
  sendTimesheetReminderEmail,
  sendTimesheetReopenedEmail,
  sendTimesheetSubmittedEmail,
} from "../../shared/email-notifications";
import {
  appUrl,
  approvalsWeekPath,
  approverWeekPath,
  emailKindFor,
  formatHours,
  formatWeekRange,
  isEmailAllowed,
  memberWeekPath,
  TIMESHEET_NOTIFICATION_TYPES,
  TimesheetEmailKind,
} from "../../shared/timesheet-notification-content";
import { log_error, sanitizePlainText } from "../../shared/utils";
import { SocketEvents } from "../../socket.io/events";
import { NotificationsService } from "../notifications/notifications.service";
import { approverIds, getApprovers } from "./approvers.service";
import type { TimesheetNotifyPayload } from "./notify-hook";

/**
 * Who hears about a timesheet event, and how (S10). Runs after the action has committed, so nothing
 * here can fail or roll back the action.
 */

interface WeekContext {
  memberName: string;
  actorName: string;
  requiredSeconds: number;
  reportedSeconds: number;
  submitNote: string | null;
  /** The reason of a rejection or a reopen. */
  reason: string | null;
}

interface Recipient {
  userId: string;
  isMember: boolean;
}

const CONTEXT_SQL = `
  SELECT m.name AS member_name, a.name AS actor_name, ts.required_seconds, ts.reported_seconds, ts.submit_note,
         (SELECT e.comment FROM timesheet_events e
           WHERE e.timesheet_id = ts.id AND e.action::text = $3
           ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS reason
    FROM timesheets ts
    JOIN users m ON m.id = ts.user_id
    LEFT JOIN users a ON a.id = $2::uuid
   WHERE ts.id = $1`;

// A muted flag on any of the person's teams in this organization mutes (S10, choice 1).
const PERSON_SQL = `
  SELECT u.name, u.email,
         COALESCE(BOOL_OR(ns.timesheet_approval_emails = FALSE), FALSE) AS approval_muted,
         COALESCE(BOOL_OR(ns.timesheet_reminder_emails = FALSE), FALSE) AS reminder_muted
    FROM users u
    LEFT JOIN notification_settings ns
      ON ns.user_id = u.id AND ns.team_id IN (SELECT id FROM teams WHERE organization_id = $2)
   WHERE u.id = $1
   GROUP BY u.id, u.name, u.email`;

// The bell item's team: one the recipient shares with the member, preferring their active team.
const RECIPIENT_TEAM_SQL = `
  SELECT tm.team_id
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id AND t.organization_id = $2
    JOIN users u ON u.id = tm.user_id
   WHERE tm.user_id = $1 AND tm.active IS NOT FALSE
   ORDER BY EXISTS (SELECT 1 FROM team_members s
                     WHERE s.team_id = tm.team_id AND s.user_id = $3 AND s.active IS NOT FALSE) DESC,
            (tm.team_id = u.active_team) DESC NULLS LAST,
            t.id
   LIMIT 1`;

// The organization owner may belong to no team. The item then goes under one of the member's.
const MEMBER_TEAM_SQL = `
  SELECT tm.team_id
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id AND t.organization_id = $2
   WHERE tm.user_id = $1 AND tm.active IS NOT FALSE
   ORDER BY t.id
   LIMIT 1`;

const pendingEmails = new Set<Promise<void>>();

/** Resolves once the emails queued so far have been handed to the sender. For tests. */
export async function flushTimesheetEmails(): Promise<void> {
  await Promise.all(Array.from(pendingEmails));
}

export interface ApproverDigest {
  approverId: string;
  organizationId: string;
  /** Every week waiting for this approver, oldest first. Never empty. */
  weeks: { timesheetId: string; userId: string; memberName: string; weekStart: string }[];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const failure = (payload: TimesheetNotifyPayload, what: string, error: unknown) => {
  const kind = what === "email" ? `, kind ${emailKindFor(payload.event)}` : "";
  log_error(new Error(`Timesheet ${what} failed (timesheet ${payload.timesheetId}, event ${payload.event}${kind}): ${messageOf(error)}`));
};

async function loadContext(payload: TimesheetNotifyPayload): Promise<WeekContext | null> {
  const reasonOf = payload.event === "rejected" || payload.event === "reopened" ? payload.event : null;
  const row = (await db.query(CONTEXT_SQL, [payload.timesheetId, payload.actorId ?? null, reasonOf])).rows[0];
  if (!row) return null;
  return {
    memberName: row.member_name || "A team member",
    actorName: row.actor_name || "An approver",
    requiredSeconds: Number(row.required_seconds ?? 0),
    reportedSeconds: Number(row.reported_seconds ?? 0),
    submitNote: row.submit_note ?? null,
    reason: row.reason ?? null,
  };
}

/** Bell and email recipients. Nobody is told about what they did themselves, except an auto-approval. */
async function resolveRecipients(payload: TimesheetNotifyPayload, approvers: string[]): Promise<Recipient[]> {
  const member: Recipient = { userId: payload.userId, isMember: true };
  const others: Recipient[] = approvers.map(userId => ({ userId, isMember: false }));
  let recipients: Recipient[] = [];
  switch (payload.event) {
    case "submitted":
    case "resubmitted":
      recipients = others;
      break;
    case "approved":
    case "rejected":
    case "reminded":
      recipients = [member];
      break;
    case "reopened":
      recipients = [member, ...others];
      break;
    case "auto_approved":
      return [member];
    default:
      return [];
  }
  return recipients.filter(recipient => recipient.userId !== payload.actorId);
}

/** The words and link of the bell item. `message` is the English fallback for `messageKey`. */
function bellFor(payload: TimesheetNotifyPayload, context: WeekContext, recipient: Recipient) {
  const range = formatWeekRange(payload.weekStart);
  const name = sanitizePlainText(context.actorName);
  const member = sanitizePlainText(context.memberName);
  const reason = sanitizePlainText(context.reason ?? "");
  const url = recipient.isMember
    ? memberWeekPath(payload.weekStart)
    : approverWeekPath(payload.weekStart, payload.timesheetId);
  const bell = (notificationTypeKey: string, messageKey: string, message: string, messageParams: Record<string, string>) => ({
    notificationTypeKey,
    messageKey,
    message,
    messageParams,
    url,
  });
  const types = TIMESHEET_NOTIFICATION_TYPES;

  switch (payload.event) {
    case "submitted":
      return bell(types.SUBMITTED, "timesheetSubmitted", `<b>${member}</b> submitted a timesheet for ${range}`, { name: member, range });
    case "resubmitted":
      return bell(types.SUBMITTED, "timesheetResubmitted", `<b>${member}</b> resubmitted a timesheet for ${range}`, { name: member, range });
    case "approved":
      return bell(types.APPROVED, "timesheetApproved", `<b>${name}</b> approved your timesheet for ${range}`, { name, range });
    case "rejected":
      return bell(types.REJECTED, "timesheetRejected", `<b>${name}</b> rejected your timesheet for ${range}. Reason: ${reason}`, { name, range, reason });
    case "reopened":
      return recipient.isMember
        ? bell(types.REOPENED, "timesheetReopened", `<b>${name}</b> reopened your timesheet for ${range}. Reason: ${reason}`, { name, range, reason })
        : bell(types.REOPENED, "timesheetReopenedForApprover", `<b>${name}</b> reopened the timesheet of <b>${member}</b> for ${range}. Reason: ${reason}`, {
            name,
            member,
            range,
            reason,
          });
    case "reminded":
      // No actor: the deadline job sent it.
      if (!payload.actorId) {
        return bell(types.REMINDER, "timesheetReminderAuto", `Your weekly timesheet for ${range} is still pending submission`, { range });
      }
      return bell(types.REMINDER, "timesheetReminder", `<b>${name}</b> reminds you to submit your timesheet for ${range}`, { name, range });
    default:
      return bell(types.AUTO_APPROVED, "timesheetAutoApproved", `Your timesheet for ${range} was approved automatically`, { range });
  }
}

async function sendBell(payload: TimesheetNotifyPayload, context: WeekContext, recipient: Recipient): Promise<void> {
  const teamId =
    (await db.query(RECIPIENT_TEAM_SQL, [recipient.userId, payload.organizationId, payload.userId])).rows[0]?.team_id ??
    (await db.query(MEMBER_TEAM_SQL, [payload.userId, payload.organizationId])).rows[0]?.team_id;
  if (!teamId) return;
  await NotificationsService.createNotification({
    ...bellFor(payload, context, recipient),
    userId: recipient.userId,
    teamId,
    taskId: null,
    projectId: null,
  });
}

function sendEmailOf(
  kind: TimesheetEmailKind,
  payload: TimesheetNotifyPayload,
  context: WeekContext,
  recipient: Recipient,
  person: { name: string | null; email: string }
): Promise<string | null> {
  const data = {
    recipientName: person.name || "there",
    memberName: context.memberName,
    // An automatic reminder is from nobody.
    actorName: kind === "reminder" && !payload.actorId ? "" : context.actorName,
    range: formatWeekRange(payload.weekStart),
    url: appUrl(
      recipient.isMember ? memberWeekPath(payload.weekStart) : approverWeekPath(payload.weekStart, payload.timesheetId)
    ),
    settingsUrl: appUrl("/worklenz/settings/notifications"),
  };
  switch (kind) {
    case "submitted": {
      const short = context.reportedSeconds < context.requiredSeconds;
      return sendTimesheetSubmittedEmail(person.email, {
        ...data,
        shortHours: short
          ? { reported: formatHours(context.reportedSeconds), required: formatHours(context.requiredSeconds) }
          : null,
        note: short ? context.submitNote : null,
      });
    }
    case "approved":
      return sendTimesheetApprovedEmail(person.email, data);
    case "rejected":
      return sendTimesheetRejectedEmail(person.email, { ...data, reason: context.reason ?? "" });
    case "reopened":
      return sendTimesheetReopenedEmail(person.email, { ...data, forMember: recipient.isMember, reason: context.reason ?? "" });
    default:
      return sendTimesheetReminderEmail(person.email, data);
  }
}

async function deliverEmails(
  payload: TimesheetNotifyPayload,
  context: WeekContext,
  recipients: Recipient[]
): Promise<void> {
  const kind = emailKindFor(payload.event);
  if (!kind || !recipients.length || getEmailConfigurationErrors().length) return;

  const settings = (
    await db.query("SELECT email_enabled, email_on_approve FROM timesheet_settings WHERE organization_id = $1", [
      payload.organizationId,
    ])
  ).rows[0];

  // One at a time, so a week with many approvers does not burst the provider's send rate.
  for (const recipient of recipients) {
    try {
      const row = (await db.query(PERSON_SQL, [recipient.userId, payload.organizationId])).rows[0];
      if (!row?.email) continue;
      const allowed = isEmailAllowed({
        kind,
        orgEmailEnabled: settings?.email_enabled !== false,
        emailOnApprove: settings?.email_on_approve === true,
        approvalEmailsMuted: row.approval_muted === true,
        reminderEmailsMuted: row.reminder_muted === true,
      });
      if (!allowed) continue;
      const messageId = await sendEmailOf(kind, payload, context, recipient, { name: row.name, email: row.email });
      if (!messageId) failure(payload, "email", "the email service did not accept it");
    } catch (error) {
      failure(payload, "email", error);
    }
  }
}

/** There is no general email queue in this app, so the send runs in the background of the request. */
function queueEmails(payload: TimesheetNotifyPayload, context: WeekContext, recipients: Recipient[]): void {
  const job: Promise<void> = deliverEmails(payload, context, recipients)
    .catch(error => failure(payload, "email", error))
    .finally(() => pendingEmails.delete(job));
  pendingEmails.add(job);
}

export interface MemberReminder {
  userId: string;
  organizationId: string;
  /** The overdue weeks, oldest first. Never empty. */
  weeks: { timesheetId: string; weekStart: string }[];
}

type Person = { name: string | null; email: string };

/**
 * A deadline email to one person, unless the organization or the person turned reminders off. Queued like
 * the others; a failure is logged with the timesheets and the kind.
 */
function queueDeadlineEmail(
  to: { userId: string; organizationId: string },
  kind: "reminder" | "approver_digest",
  timesheetIds: string[],
  send: (person: Person) => Promise<string | null>
): void {
  const deliver = async () => {
    if (getEmailConfigurationErrors().length) return;
    const settings = (
      await db.query("SELECT email_enabled FROM timesheet_settings WHERE organization_id = $1", [to.organizationId])
    ).rows[0];
    const person = (await db.query(PERSON_SQL, [to.userId, to.organizationId])).rows[0];
    if (!person?.email) return;
    const allowed = isEmailAllowed({
      kind: "reminder",
      orgEmailEnabled: settings?.email_enabled !== false,
      emailOnApprove: false,
      approvalEmailsMuted: person.approval_muted === true,
      reminderEmailsMuted: person.reminder_muted === true,
    });
    if (!allowed) return;
    if (!(await send({ name: person.name, email: person.email }))) throw new Error("the email service did not accept it");
  };
  const job: Promise<void> = deliver()
    .catch(error => {
      log_error(
        new Error(`Timesheet email failed (timesheet ${timesheetIds.join(", ")}, kind ${kind}, user ${to.userId}): ${messageOf(error)}`)
      );
    })
    .finally(() => pendingEmails.delete(job));
  pendingEmails.add(job);
}

/** A bell item from the deadline job, filed under a team the recipient shares with `memberId`. */
async function sendDeadlineBell(
  to: { userId: string; organizationId: string },
  memberId: string,
  bell: { messageKey: string; message: string; messageParams: Record<string, string>; url: string }
): Promise<void> {
  const teamId =
    (await db.query(RECIPIENT_TEAM_SQL, [to.userId, to.organizationId, memberId])).rows[0]?.team_id ??
    (await db.query(MEMBER_TEAM_SQL, [memberId, to.organizationId])).rows[0]?.team_id;
  if (!teamId) return;
  await NotificationsService.createNotification({
    ...bell,
    notificationTypeKey: TIMESHEET_NOTIFICATION_TYPES.REMINDER,
    userId: to.userId,
    teamId,
    taskId: null,
    projectId: null,
  });
}

/** One bell item and one email for all of a member's overdue weeks. Never throws. */
export async function dispatchMemberReminder(reminder: MemberReminder): Promise<void> {
  const { userId, organizationId, weeks } = reminder;
  const [first] = weeks;
  // One week reads and links like any other reminder.
  if (weeks.length === 1) {
    await dispatchTimesheetEvent({ event: "reminded", userId, organizationId, ...first });
    return;
  }

  const timesheetIds = weeks.map(week => week.timesheetId);
  const ranges = weeks.map(week => formatWeekRange(week.weekStart));
  const path = memberWeekPath(first.weekStart);
  try {
    const approvers = approverIds(await getApprovers(userId, organizationId));
    for (const week of weeks) {
      const message = { timesheet_id: week.timesheetId, user_id: userId, week_start: week.weekStart, event: "reminded" };
      for (const id of new Set([userId, ...approvers])) IO.emitToRoom(`user:${id}`, SocketEvents.TIMESHEET_UPDATED, message);
    }
    await sendDeadlineBell({ userId, organizationId }, userId, {
      messageKey: "timesheetReminderAutoMany",
      message: `Your weekly timesheets are still pending submission: ${ranges.join(", ")}`,
      messageParams: { range: ranges.join(", ") },
      url: path,
    });
  } catch (error) {
    log_error(new Error(`Timesheet notification failed (timesheet ${timesheetIds.join(", ")}, kind reminder): ${messageOf(error)}`));
  }
  queueDeadlineEmail({ userId, organizationId }, "reminder", timesheetIds, person =>
    sendTimesheetReminderEmail(person.email, {
      recipientName: person.name || "there",
      memberName: person.name || "there",
      actorName: "",
      range: ranges[0],
      ranges,
      url: appUrl(path),
      settingsUrl: appUrl("/worklenz/settings/notifications"),
    })
  );
}

/** The deadline reminder to one approver: one bell item and one email. Never throws. */
export async function dispatchApproverDigest(digest: ApproverDigest): Promise<void> {
  const to = { userId: digest.approverId, organizationId: digest.organizationId };
  const timesheetIds = digest.weeks.map(week => week.timesheetId);
  // The approvals queue of the oldest week waiting.
  const path = approvalsWeekPath(digest.weeks[0].weekStart);
  try {
    const total = digest.weeks.length;
    await sendDeadlineBell(to, digest.weeks[0].userId, {
      messageKey: total === 1 ? "timesheetApproverDigestOne" : "timesheetApproverDigest",
      message: `You have ${total} ${total === 1 ? "timesheet" : "timesheets"} waiting for your review`,
      messageParams: { total: String(total) },
      url: path,
    });
  } catch (error) {
    log_error(new Error(`Timesheet notification failed (timesheet ${timesheetIds.join(", ")}, kind approver_digest): ${messageOf(error)}`));
  }
  queueDeadlineEmail(to, "approver_digest", timesheetIds, person =>
    sendTimesheetApproverDigestEmail(person.email, {
      recipientName: person.name || "there",
      items: digest.weeks.map(week => `${week.memberName}'s weekly timesheet for ${formatWeekRange(week.weekStart)}`),
      url: appUrl(path),
      settingsUrl: appUrl("/worklenz/settings/notifications"),
    })
  );
}

/** Never throws. */
export async function dispatchTimesheetEvent(payload: TimesheetNotifyPayload): Promise<void> {
  try {
    const approvers = await getApprovers(payload.userId, payload.organizationId);

    // Open screens refetch: the member's and everyone who can decide the week.
    const message = {
      timesheet_id: payload.timesheetId,
      user_id: payload.userId,
      week_start: payload.weekStart,
      event: payload.event,
    };
    for (const userId of new Set([payload.userId, ...approverIds(approvers)])) {
      IO.emitToRoom(`user:${userId}`, SocketEvents.TIMESHEET_UPDATED, message);
    }

    // The week's approvers: Team Leads and optional ones, or Owner and Admins when there is no Team Lead.
    const weekApprovers = Array.from(new Set([...approvers.mandatory, ...approvers.optional, ...approvers.fallback]));
    const recipients = await resolveRecipients(payload, weekApprovers);
    if (!recipients.length) return;
    const context = await loadContext(payload);
    if (!context) return;

    for (const recipient of recipients) {
      try {
        await sendBell(payload, context, recipient);
      } catch (error) {
        failure(payload, "notification", error);
      }
    }
    queueEmails(payload, context, recipients);
  } catch (error) {
    failure(payload, "notification", error);
  }
}
