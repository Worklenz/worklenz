import { z } from "zod";
import { assertUuid, IProjectMemberRecord } from "./helpers";
import { defineTool } from "./types";

const MAX_MEMBERS = 100;

export const listProjectMembers = defineTool({
  name: "list_project_members",
  scope: "read",
  title: "List project members",
  description:
    "Lists members of a Worklenz project with their project_member_id, team_member_id, name, and job title. " +
    "Use project_member_id values when assigning tasks with create_task or update_task.",
  inputSchema: {
    project_id: z.string().uuid().describe("The project UUID."),
  },
  run: async ({ api }, args) => {
    const projectId = assertUuid(args.project_id, "project_id");
    const rows = await api.get<IProjectMemberRecord[]>(`/api/v1/project-members/${projectId}`);
    const list = Array.isArray(rows) ? rows.slice(0, MAX_MEMBERS) : [];

    return {
      data: {
        project_id: projectId,
        members: list.map((m) => ({
          project_member_id: m.id,
          team_member_id: m.team_member_id,
          user_id: m.user_id,
          name: m.name,
          job_title: m.job_title ?? null,
        })),
        total: Array.isArray(rows) ? rows.length : 0,
      },
      targetIds: list.map((m) => m.id),
    };
  },
});
