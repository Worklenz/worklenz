import { PoolClient } from "pg";
import axios from "axios";
import { assertSafeExternalHost, publicHttpAgent, publicHttpsAgent } from "../../shared/ssrf-guard";
import { getKey, uploadBuffer } from "../../shared/storage";
import {
  ImportedJiraAttachment,
  ImportedJiraComment,
  ImportedJiraWorklog,
  TaskAttachmentImportContext,
  TaskCommentImportContext,
} from "./types";
import {
  clampText,
  normalizeFileExtension,
  parseImportedArray,
  safeDate,
} from "./value-utils";
import { canWriteDailyTime } from "../daily-time-limit.service";
import { createWeekGuard, timesheetsOnColumn, TimesheetLockedError } from "../timesheets/write-guard.service";

/** Imports Jira comments attached to a staged task's raw payload. Returns the number of comments inserted. */
export const importTaskComments = async (
  client: PoolClient,
  taskId: string,
  raw: unknown,
  ctx: TaskCommentImportContext,
): Promise<number> => {
  if (!ctx.creatorTeamMemberId) return 0;
  const comments = parseImportedArray<ImportedJiraComment>(
    raw,
    "__jira_comments",
  );
  let imported = 0;
  for (const comment of comments) {
    const body = (comment?.body || "").trim();
    if (!body) continue;
    const author = (comment?.author || "Unknown").trim();
    const createdSuffix = comment?.created ? ` (${comment.created})` : "";
    const content = clampText(
      `${author}${createdSuffix}: ${body}`.trim(),
      5000,
    );
    if (!content) continue;
    const createdAt = safeDate(comment?.created || null);
    const sourceAccountId = (comment?.authorAccountId || "").trim();
    const sourceEmail = (comment?.authorEmail || "").trim().toLowerCase();
    const mappedUserId =
      (sourceAccountId ? ctx.assigneeMap.get(sourceAccountId) : null) ||
      (sourceAccountId
        ? ctx.assigneeMap.get(sourceAccountId.toLowerCase())
        : null) ||
      (sourceEmail ? ctx.assigneeMap.get(sourceEmail) : null) ||
      null;
    const mappedTeamMemberId = mappedUserId
      ? ctx.teamMemberUserMap.get(mappedUserId) || null
      : null;
    const emailTeamMemberId = sourceEmail
      ? ctx.teamMemberEmailMap.get(sourceEmail) || null
      : null;

    let commentUserId = ctx.createdByUserId;
    let commentTeamMemberId = ctx.creatorTeamMemberId;

    if (mappedUserId && mappedTeamMemberId) {
      commentUserId = mappedUserId;
      commentTeamMemberId = mappedTeamMemberId;
    } else if (sourceEmail && emailTeamMemberId) {
      const resolvedUserId =
        ctx.teamMemberUserIdByEmailMap.get(sourceEmail) || null;
      if (resolvedUserId) {
        commentUserId = resolvedUserId;
        commentTeamMemberId = emailTeamMemberId;
      }
    }

    const result = await client.query(
      `INSERT INTO task_comments (user_id, team_member_id, task_id, created_at, updated_at)
           VALUES ($1, $2, $3, COALESCE($4::timestamptz, NOW()), COALESCE($4::timestamptz, NOW()))
           RETURNING id`,
      [commentUserId, commentTeamMemberId, taskId, createdAt],
    );
    const commentId = result.rows?.[0]?.id || null;
    if (!commentId) continue;
    await client.query(
      "INSERT INTO task_comment_contents (index, comment_id, text_content) VALUES ($1, $2, $3)",
      [0, commentId, content],
    );
    imported += 1;
  }
  return imported;
};

/** A worklog that was not imported because its week is Submitted (or locked Approved) on a timesheet. */
export interface SkippedLockedWorklog {
  taskId: string;
  loggedAt: string;
  seconds: number;
  weekStart: string;
  status: string;
}

/**
 * Imports Jira worklogs attached to a staged task's raw payload. Returns the number of worklogs inserted.
 * Worklogs dated in a locked timesheet week are skipped; pass `skippedLocked` to collect them.
 */
export const importTaskWorklogs = async (
  client: PoolClient,
  taskId: string,
  raw: unknown,
  createdByUserId: string,
  skippedLocked?: SkippedLockedWorklog[],
): Promise<number> => {
  const worklogs = parseImportedArray<ImportedJiraWorklog>(
    raw,
    "__jira_worklogs",
  );
  let imported = 0;

  let teamId: string | undefined;
  let timesheetsOn = false;
  if (worklogs.length > 0 && createdByUserId) {
    const taskLookup = await client.query(
      `SELECT p.team_id, ${timesheetsOnColumn("p.team_id")} FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = $1 LIMIT 1;`,
      [taskId]
    );
    teamId = taskLookup.rows[0]?.team_id;
    timesheetsOn = taskLookup.rows[0]?.timesheets_on === true;
  }
  // Does nothing (no further queries) when approvals are off for the org.
  const weekGuard = teamId && createdByUserId ? await createWeekGuard(client, teamId, { known: timesheetsOn }) : null;

  for (const worklog of worklogs) {
    const seconds = Math.max(0, Number(worklog?.timeSpentSeconds || 0));
    if (!seconds) continue;

    const loggedAt = safeDate(worklog?.started || worklog?.created || null);

    if (weekGuard?.active) {
      try {
        await weekGuard.assertEditable(createdByUserId, [loggedAt || new Date()]);
      } catch (lockError) {
        if (!(lockError instanceof TimesheetLockedError)) throw lockError;
        skippedLocked?.push({
          taskId,
          loggedAt: (loggedAt || new Date()).toISOString(),
          seconds,
          weekStart: lockError.weekStart,
          status: lockError.timesheetStatus,
        });
        continue;
      }
    }

    if (teamId && createdByUserId) {
      const allowed = await canWriteDailyTime(
        client,
        teamId,
        createdByUserId,
        [{ start: loggedAt || new Date(), seconds, isTimedSession: false }],
        []
      );
      if (!allowed) {
        // Skip entry that exceeds the daily 24-hour limit to maintain database integrity
        continue;
      }
    }

    const author = (worklog?.author || "Unknown").trim();
    const startedSuffix = worklog?.started ? ` (${worklog.started})` : "";
    const note = (worklog?.comment || "").trim();
    const description = clampText(
      `Imported from Jira by ${author}${startedSuffix}${note ? ` - ${note}` : ""}`.trim(),
      500,
    );
    await client.query(
      `INSERT INTO task_work_log (time_spent, description, task_id, user_id, created_at, updated_at, logged_by_timer)
           VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, NOW()), COALESCE($5::timestamptz, NOW()), FALSE)`,
      [seconds, description || null, taskId, createdByUserId, loggedAt],
    );
    imported += 1;
  }
  return imported;
};

/** Downloads and imports Jira attachments referenced in a staged task's raw payload. */
export const importTaskAttachments = async (
  client: PoolClient,
  taskId: string,
  raw: unknown,
  ctx: TaskAttachmentImportContext,
): Promise<{ attachments: number; attachmentFailures: number }> => {
  let attachments = 0;
  let attachmentFailures = 0;
  if (!ctx.shouldImportAttachments || !ctx.targetTeamId) {
    return { attachments, attachmentFailures };
  }
  const items = parseImportedArray<ImportedJiraAttachment>(
    raw,
    "__jira_attachments",
  );
  for (const attachment of items) {
    const sourceUrl = (attachment?.url || "").trim();
    if (!sourceUrl) continue;
    const fileName = clampText(
      (attachment?.filename || "jira-attachment").trim() ||
        "jira-attachment",
      110,
    );
    const extension = normalizeFileExtension(
      fileName,
      attachment?.mimeType || null,
      sourceUrl,
    );
    const contentType = attachment?.mimeType || "application/octet-stream";
    try {
      const parsedUrl = new URL(sourceUrl);
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") throw new Error("Unsupported attachment URL");
      assertSafeExternalHost(sourceUrl);
      const jiraHost = ctx.jiraDomain ? assertSafeExternalHost(ctx.jiraDomain) : null;
      const canSendCredentials = parsedUrl.protocol === "https:" && jiraHost === parsedUrl.hostname;
      let response = await axios.get<ArrayBuffer>(sourceUrl, {
        httpAgent: publicHttpAgent,
        httpsAgent: publicHttpsAgent,
        maxRedirects: 0,
        proxy: false,
        responseType: "arraybuffer",
        timeout: 30000,
        validateStatus: status => (status >= 200 && status < 300) || status === 303,
        headers: ctx.jiraAuthHeader && canSendCredentials
          ? { Authorization: ctx.jiraAuthHeader, Accept: "*/*" }
          : { Accept: "*/*" },
      });

      if (response.status === 303) {
        if (!response.headers?.location) {
          throw new Error("303 redirect missing Location header");
        }
        const redirectUrl = new URL(response.headers.location, sourceUrl).toString();
        const redirectParsed = new URL(redirectUrl);
        if (redirectParsed.protocol !== "http:" && redirectParsed.protocol !== "https:") {
          throw new Error("Unsupported attachment redirect URL");
        }
        assertSafeExternalHost(redirectUrl);
        const canSendRedirectCreds = redirectParsed.protocol === "https:" && jiraHost === redirectParsed.hostname;
        response = await axios.get<ArrayBuffer>(redirectUrl, {
          httpAgent: publicHttpAgent,
          httpsAgent: publicHttpsAgent,
          maxRedirects: 0,
          proxy: false,
          responseType: "arraybuffer",
          timeout: 30000,
          headers: ctx.jiraAuthHeader && canSendRedirectCreds
            ? { Authorization: ctx.jiraAuthHeader, Accept: "*/*" }
            : { Accept: "*/*" },
        });
      }
      const buffer = Buffer.from(response.data);
      const sizeBytes =
        attachment?.size && attachment.size > 0
          ? attachment.size
          : buffer.length;
      const insert = await client.query(
        `INSERT INTO task_attachments (name, task_id, team_id, project_id, uploaded_by, size, type)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id`,
        [
          fileName,
          taskId,
          ctx.targetTeamId,
          ctx.targetProjectId,
          ctx.createdByUserId,
          sizeBytes,
          extension,
        ],
      );
      const attachmentId = insert.rows?.[0]?.id || null;
      if (!attachmentId) {
        attachmentFailures += 1;
        continue;
      }
      const storageKey = getKey(
        ctx.targetTeamId,
        ctx.targetProjectId,
        attachmentId,
        extension,
      );
      const uploaded = await uploadBuffer(buffer, contentType, storageKey);
      if (!uploaded) {
        await client.query("DELETE FROM task_attachments WHERE id = $1", [
          attachmentId,
        ]);
        attachmentFailures += 1;
        continue;
      }
      attachments += 1;
    } catch (err) {
      attachmentFailures += 1;
    }
  }
  return { attachments, attachmentFailures };
};
