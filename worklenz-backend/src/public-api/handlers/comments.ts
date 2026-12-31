import { Response } from "express";
import db from "../../config/db";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import {
  createTaskCommentInTx,
  publishTaskCommentCreatedEffects,
} from "../../services/task-comment.service";
import { discardPendingAuditMirrors, flushPendingAuditMirrors } from "../../services/activity-logs/activity-logs.service";
import { PROJECT_ROLE_PERMISSIONS } from "../../shared/organization-permissions";
import { checkProjectRolePermission } from "../../shared/project-role-permissions";
import { log_error } from "../../shared/utils";
import { PublicApiError } from "../errors";
import { markPublicApiCommitted } from "../idempotency";
import { toIsoUtc } from "../pagination";
import { plainText, toStoredText } from "../text";
import { assertStoredLength, createTaskCommentBodySchema, MAX_COMMENT_LENGTH, parseOrThrow, taskIdParamSchema } from "../validation";
import { assertTaskEditable, assertWritableMember, getTaskWriteContext } from "./guards";
import { canViewTask } from "./visibility";

export interface IPublicApiComment {
  id: string;
  task_id: string;
  project_id: string;
  content: string;
  author: {
    id: string;
    team_member_id: string | null;
    name: string | null;
  };
  created_at: string | null;
  updated_at: string | null;
}

export const serializeComment = (input: {
  id: string;
  task_id: string;
  project_id: string;
  content: string;
  author_id: string;
  author_team_member_id: string | null;
  author_name: string | null;
  created_at: Date | string | null;
  updated_at: Date | string | null;
}): IPublicApiComment => ({
  id: input.id,
  task_id: input.task_id,
  project_id: input.project_id,
  content: plainText(input.content),
  author: {
    id: input.author_id,
    team_member_id: input.author_team_member_id ?? null,
    name: plainText(input.author_name),
  },
  created_at: toIsoUtc(input.created_at),
  updated_at: toIsoUtc(input.updated_at),
});

export const createTaskComment = async (
  req: IWorkLenzRequest,
  res: Response
): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  await assertWritableMember(user, auth.teamId);

  const { id: taskId } = parseOrThrow(taskIdParamSchema, req.params);
  const body = parseOrThrow(createTaskCommentBodySchema, req.body);

  const visible = await canViewTask(user, taskId);
  if (!visible) {
    throw new PublicApiError(404, "not_found", "Task not found.");
  }

  const taskCtx = await getTaskWriteContext(taskId, auth.teamId, user.id);
  if (!taskCtx) {
    throw new PublicApiError(404, "not_found", "Task not found.");
  }
  if (taskCtx.project_archived || taskCtx.archived) {
    throw new PublicApiError(403, "forbidden", "Cannot comment on an archived task or project.");
  }

  const perm = await checkProjectRolePermission(
    user.id,
    taskCtx.project_id,
    PROJECT_ROLE_PERMISSIONS.COMMENT
  );
  if (!perm.allowed) {
    throw new PublicApiError(403, "forbidden", "You do not have permission to comment on this task.");
  }

  await assertTaskEditable(user, taskId);

  const sanitizedContent = toStoredText(body.content);
  if (!sanitizedContent) {
    throw new PublicApiError(
      400,
      "invalid_request",
      "Comment content cannot be empty."
    );
  }

  // Comments are shown as HTML, so line breaks must be stored as tags.
  const storedContent = sanitizedContent.replace(/\r?\n/g, "<br>");
  assertStoredLength("content", storedContent, MAX_COMMENT_LENGTH);

  const client = await db.pool.connect();
  let transactionStarted = false;
  let created;
  let metaRow: { team_member_id: string | null; created_at: Date | string; updated_at: Date | string } | undefined;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    created = await createTaskCommentInTx(client, {
      taskId,
      userId: user.id,
      teamId: auth.teamId,
      content: storedContent,
      mentions: [],
      logActivityInTx: true,
    });

    const metaResult = await client.query(
      `SELECT team_member_id, created_at, updated_at
         FROM task_comments
        WHERE id = $1
        LIMIT 1`,
      [created.id]
    );
    metaRow = metaResult.rows[0] as typeof metaRow;

    await client.query("COMMIT");
    transactionStarted = false;
    flushPendingAuditMirrors(client);
    markPublicApiCommitted(res);
  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(log_error);
    }
    throw error;
  } finally {
    discardPendingAuditMirrors(client);
    client.release();
  }

  // Post-commit best-effort notifications, link extraction, and room broadcast.
  void publishTaskCommentCreatedEffects({
    comment: created,
    taskId,
    userId: user.id,
    userName: user.name || "Unknown User",
    teamId: auth.teamId,
    content: storedContent,
  });

  const nowIso = new Date().toISOString();
  return res.status(201).json(
    serializeComment({
      id: created.id,
      task_id: taskId,
      project_id: created.project_id,
      content: sanitizedContent,
      author_id: user.id,
      author_team_member_id: metaRow?.team_member_id ?? user.team_member_id ?? null,
      author_name: user.name ?? null,
      created_at: metaRow?.created_at ?? nowIso,
      updated_at: metaRow?.updated_at ?? metaRow?.created_at ?? nowIso,
    })
  );
};
