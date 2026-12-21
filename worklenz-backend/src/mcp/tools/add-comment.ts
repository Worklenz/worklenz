import { z } from "zod";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ICreatedComment {
  id?: string;
}

export const addComment = defineTool({
  name: "add_comment",
  scope: "write",
  title: "Add comment",
  description:
    "Adds a plain-text comment to a task. The comment is posted as the connected user. " +
    "Pass the task id and the comment text (max 2000 characters). " +
    "Guests cannot comment.",
  inputSchema: {
    task_id: z.string().uuid().describe("The task to comment on."),
    content: z.string().min(1).max(2000).describe("The comment text (plain text, no HTML)."),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const { task_id, content } = args;
    if (!UUID_RE.test(task_id)) throw new ToolInputError("task_id must be a valid UUID.");
    if (!content.trim()) throw new ToolInputError("content must not be empty.");

    const result = await api.post<ICreatedComment>("/api/v1/task-comments", {
      task_id,
      content: content.trim(),
      mentions: [],
      attachments: [],
    });

    return {
      data: {
        task_id,
        comment_id: result?.id ?? null,
        content: content.trim(),
      },
      targetIds: [task_id],
    };
  },
});
