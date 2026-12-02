import { z } from "zod";
import { assertUuid, IPhaseRecord } from "./helpers";
import { defineTool } from "./types";

export const listPhases = defineTool({
  name: "list_phases",
  scope: "read",
  title: "List phases / sprints",
  description:
    "Lists all phases (general projects) or sprints (software projects) in a Worklenz project, " +
    "including their id, name, dates, sprint status ('planned', 'active', 'completed'), sprint goal, and task/point counts.",
  inputSchema: {
    project_id: z.string().uuid().describe("The project UUID."),
  },
  run: async ({ api }, args) => {
    const projectId = assertUuid(args.project_id, "project_id");
    const phases = await api.get<IPhaseRecord[]>("/api/v1/task-phases", { id: projectId });
    const list = Array.isArray(phases) ? phases : [];

    return {
      data: {
        project_id: projectId,
        phases: list.map((p) => ({
          id: p.id,
          name: p.name,
          sprint_status: p.sprint_status ?? "planned",
          sprint_goal: p.sprint_goal ?? null,
          start_date: p.start_date ?? null,
          end_date: p.end_date ?? null,
          task_count: Number(p.usage ?? p.issue_count ?? 0),
          done_count: p.done_issue_count != null ? Number(p.done_issue_count) : null,
          total_points: p.total_points != null ? Number(p.total_points) : null,
          done_points: p.done_points != null ? Number(p.done_points) : null,
        })),
      },
      targetIds: list.map((p) => p.id),
    };
  },
});
