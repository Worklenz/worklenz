import { z } from "zod";
import { assertPhaseInProject, assertUuid, IPhaseRecord } from "./helpers";
import { defineTool, idempotencyKeySchema } from "./types";

export const manageSprint = defineTool({
  name: "manage_sprint",
  scope: "write",
  title: "Start or complete sprint",
  description:
    "Starts a planned sprint or completes an active sprint in a software project. " +
    "When completing a sprint, optionally pass destination_phase_id to move incomplete tasks to another planned sprint (defaults to backlog).",
  inputSchema: {
    project_id: z.string().uuid().describe("The project UUID."),
    phase_id: z.string().uuid().describe("The sprint/phase UUID (from list_phases)."),
    action: z.enum(["start", "complete"]).describe("Whether to 'start' or 'complete' the sprint."),
    destination_phase_id: z.string().uuid().optional().describe(
      "Only for 'complete': planned sprint UUID to move incomplete tasks into (omit to move to backlog)."
    ),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const projectId = assertUuid(args.project_id, "project_id");
    const phaseId = assertUuid(args.phase_id, "phase_id");

    await assertPhaseInProject(api, projectId, phaseId);

    if (args.action === "start") {
      const started = await api.post<IPhaseRecord>(`/api/v1/task-phases/${phaseId}/start?id=${projectId}`, {});
      return {
        data: {
          id: phaseId,
          project_id: projectId,
          name: started?.name ?? null,
          sprint_status: started?.sprint_status ?? "active",
          start_date: started?.start_date ?? null,
          end_date: started?.end_date ?? null,
        },
        targetIds: [phaseId],
      };
    }

    if (args.destination_phase_id) {
      await assertPhaseInProject(api, projectId, args.destination_phase_id);
    }

    const completed = await api.post<IPhaseRecord & { moved_count?: number; archived_count?: number }>(
      `/api/v1/task-phases/${phaseId}/complete?id=${projectId}`,
      { destination_phase_id: args.destination_phase_id ?? "backlog" }
    );

    return {
      data: {
        id: phaseId,
        project_id: projectId,
        name: completed?.name ?? null,
        sprint_status: completed?.sprint_status ?? "completed",
        moved_count: completed?.moved_count ?? 0,
      },
      targetIds: [phaseId],
    };
  },
});
