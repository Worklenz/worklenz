import { z } from "zod";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const logTime = defineTool({
  name: "log_time",
  scope: "write",
  title: "Log time",
  description:
    "Logs time against a task on behalf of the connected user. " +
    "Pass the task id, duration in minutes (must be a positive integer), and optionally a date (YYYY-MM-DD). " +
    "The date defaults to today. Guests cannot log time.",
  inputSchema: {
    task_id: z.string().uuid().describe("The task to log time against."),
    minutes: z.number().int().min(1).max(1440).describe("Duration in minutes (1–1440)."),
    date: z.string().optional().describe("Date in YYYY-MM-DD format (default: today)."),
    note: z.string().max(500).optional().describe("Optional note for the time entry."),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const { task_id, minutes, note } = args;
    if (!UUID_RE.test(task_id)) throw new ToolInputError("task_id must be a valid UUID.");

    const dateStr = args.date ?? new Date().toISOString().slice(0, 10);
    if (!ISO_DATE_RE.test(dateStr)) throw new ToolInputError("date must be in YYYY-MM-DD format.");

    const seconds_spent = minutes * 60;
    const body: Record<string, unknown> = {
      id: task_id,
      seconds_spent,
      formatted_start: dateStr,
    };
    if (note) body.description = note;

    await api.post("/api/v1/task-time-log", body);

    return {
      data: {
        task_id,
        minutes_logged: minutes,
        date: dateStr,
        note: note ?? null,
      },
      targetIds: [task_id],
    };
  },
});
