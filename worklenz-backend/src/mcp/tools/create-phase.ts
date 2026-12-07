import { z } from "zod";
import { assertIsoDate, assertUuid, IPhaseRecord } from "./helpers";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

export const createPhase = defineTool({
  name: "create_phase",
  scope: "write",
  title: "Create phase / sprint",
  description:
    "Creates a new phase (general project) or planned sprint (software project) in a Worklenz project. " +
    "Requires project_id and name; optionally accepts start_date, end_date (YYYY-MM-DD), and sprint_goal.",
  inputSchema: {
    project_id: z.string().uuid().describe("The project UUID."),
    name: z.string().min(2).max(50).describe("Phase or sprint name (2-50 chars)."),
    start_date: z.string().optional().describe("Optional start date (YYYY-MM-DD)."),
    end_date: z.string().optional().describe("Optional end date (YYYY-MM-DD)."),
    sprint_goal: z.string().max(500).optional().describe("Optional sprint goal (max 500 chars)."),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const projectId = assertUuid(args.project_id, "project_id");
    const name = args.name.trim();
    if (!name) throw new ToolInputError("name must not be empty.");

    const startDate = args.start_date ? assertIsoDate(args.start_date, "start_date") : undefined;
    const endDate = args.end_date ? assertIsoDate(args.end_date, "end_date") : undefined;
    if (startDate && endDate && endDate < startDate) {
      throw new ToolInputError("end_date cannot be before start_date.");
    }

    const body: Record<string, unknown> = { name };
    if (startDate) body.start_date = `${startDate}T00:00:00.000Z`;
    if (endDate) body.end_date = `${endDate}T23:59:59.000Z`;
    if (args.sprint_goal?.trim()) body.sprint_goal = args.sprint_goal.trim();

    const created = await api.post<IPhaseRecord>(`/api/v1/task-phases?id=${projectId}`, body);
    if (!created?.id) throw new Error("Phase or sprint was not created.");

    return {
      data: {
        id: created.id,
        project_id: projectId,
        name: created.name,
        sprint_status: created.sprint_status ?? "planned",
        start_date: created.start_date ?? null,
        end_date: created.end_date ?? null,
        sprint_goal: created.sprint_goal ?? null,
      },
      targetIds: [created.id],
    };
  },
});
