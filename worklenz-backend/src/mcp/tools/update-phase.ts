import { z } from "zod";
import { assertIsoDate, assertPhaseInProject, assertUuid, IPhaseRecord } from "./helpers";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

export const updatePhase = defineTool({
  name: "update_phase",
  scope: "write",
  title: "Update phase / sprint",
  annotations: { destructiveHint: false, idempotentHint: true },
  description:
    "Updates an existing phase or sprint's name, start_date, end_date (YYYY-MM-DD), or sprint_goal. " +
    "Pass project_id, phase_id, and only the fields you want to change.",
  inputSchema: {
    project_id: z.string().uuid().describe("The project UUID."),
    phase_id: z.string().uuid().describe("The phase or sprint UUID (from list_phases)."),
    name: z.string().min(2).max(50).optional().describe("New phase or sprint name (2-50 chars)."),
    start_date: z.string().nullable().optional().describe("New start date (YYYY-MM-DD) or null to clear."),
    end_date: z.string().nullable().optional().describe("New end date (YYYY-MM-DD) or null to clear."),
    sprint_goal: z.string().max(500).nullable().optional().describe("New sprint goal or null to clear."),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const projectId = assertUuid(args.project_id, "project_id");
    const phaseId = assertUuid(args.phase_id, "phase_id");

    if (
      args.name === undefined &&
      args.start_date === undefined &&
      args.end_date === undefined &&
      args.sprint_goal === undefined
    ) {
      throw new ToolInputError("Provide at least one field to update.");
    }

    const existing = await assertPhaseInProject(api, projectId, phaseId);

    const nextName = args.name !== undefined ? args.name.trim() : existing.name;
    if (!nextName) throw new ToolInputError("name must not be empty.");

    const startDate =
      args.start_date === undefined
        ? existing.start_date
        : args.start_date === null
          ? null
          : `${assertIsoDate(args.start_date, "start_date")}T00:00:00.000Z`;
    const endDate =
      args.end_date === undefined
        ? existing.end_date
        : args.end_date === null
          ? null
          : `${assertIsoDate(args.end_date, "end_date")}T23:59:59.000Z`;

    if (startDate && endDate && new Date(endDate).getTime() < new Date(startDate).getTime()) {
      throw new ToolInputError("end_date cannot be before start_date.");
    }

    const body: Record<string, unknown> = {};
    if (args.name !== undefined) {
      if (nextName.length < 2 || nextName.length > 50) {
        throw new ToolInputError("name must be between 2 and 50 characters.");
      }
      body.name = nextName;
    }
    if (args.start_date !== undefined) body.start_date = startDate;
    if (args.end_date !== undefined) body.end_date = endDate;
    if (args.sprint_goal !== undefined) {
      body.sprint_goal = args.sprint_goal === null ? null : args.sprint_goal.trim();
    }

    const updated = await api.put<IPhaseRecord>(`/api/v1/task-phases/${phaseId}?id=${projectId}`, body);

    const resolvedSprintGoal =
      updated && Object.prototype.hasOwnProperty.call(updated, "sprint_goal")
        ? updated.sprint_goal ?? null
        : args.sprint_goal !== undefined
          ? (args.sprint_goal === null ? null : args.sprint_goal.trim())
          : existing.sprint_goal ?? null;

    return {
      data: {
        id: phaseId,
        project_id: projectId,
        name: updated?.name ?? nextName,
        start_date: updated?.start_date ?? startDate ?? null,
        end_date: updated?.end_date ?? endDate ?? null,
        sprint_goal: resolvedSprintGoal,
      },
      targetIds: [phaseId],
    };
  },
});
