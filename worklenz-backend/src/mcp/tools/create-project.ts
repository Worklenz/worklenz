import { z } from "zod";
import { getBaseUrl } from "../../cron_jobs/helpers";
import { assertIsoDate } from "./helpers";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const DEFAULT_COLOR = "#1890ff";

interface IProjectStatus {
  id: string;
  name: string;
}

interface ICreatedProject {
  id?: string;
  name?: string;
  key?: string;
  project_type?: string;
}

export const createProject = defineTool({
  name: "create_project",
  scope: "write",
  title: "Create project",
  description:
    "Creates a new Worklenz project (requires Owner or Admin role). " +
    "Supports 'general' (phases) or 'software' (sprints) project_type, optional status name, notes, and start/end dates.",
  inputSchema: {
    name: z.string().min(1).max(100).describe("Project name (required, max 100 chars)."),
    project_type: z.enum(["general", "software"]).optional().describe("Project type: 'general' (default) or 'software' (enables sprints)."),
    status: z.string().max(100).optional().describe("Optional project status name (defaults to the workspace's first status)."),
    notes: z.string().max(500).optional().describe("Optional project notes/summary (max 500 chars)."),
    color_code: z.string().optional().describe("Optional hex color code (e.g. '#1890ff')."),
    start_date: z.string().optional().describe("Optional start date (YYYY-MM-DD)."),
    end_date: z.string().optional().describe("Optional end date (YYYY-MM-DD)."),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const name = args.name.trim();
    if (!name) throw new ToolInputError("name must not be empty.");

    const statuses = await api.get<IProjectStatus[]>("/api/v1/project-statuses");
    const statusList = Array.isArray(statuses) ? statuses : [];
    if (!statusList.length) throw new ToolInputError("No project statuses found in this workspace.");

    let statusObj = statusList[0];
    if (args.status) {
      const match = statusList.find((s) => s.name.toLowerCase() === args.status!.trim().toLowerCase());
      if (!match) {
        throw new ToolInputError(
          `Unknown project status "${args.status}". Valid statuses: ${statusList.map((s) => s.name).join(", ")}.`
        );
      }
      statusObj = match;
    }

    const colorCode = args.color_code?.trim() || DEFAULT_COLOR;
    if (!HEX_COLOR_RE.test(colorCode)) {
      throw new ToolInputError("color_code must be a 6-digit hex color like #1890ff.");
    }

    const startDate = args.start_date ? assertIsoDate(args.start_date, "start_date") : undefined;
    const endDate = args.end_date ? assertIsoDate(args.end_date, "end_date") : undefined;
    if (startDate && endDate && endDate < startDate) {
      throw new ToolInputError("end_date cannot be before start_date.");
    }

    const body: Record<string, unknown> = {
      name,
      status_id: statusObj.id,
      color_code: colorCode,
      project_type: args.project_type ?? "general",
    };
    if (args.notes?.trim()) body.notes = args.notes.trim();
    if (startDate) body.start_date = startDate;
    if (endDate) body.end_date = endDate;

    const created = await api.post<ICreatedProject>("/api/v1/projects", body);
    if (!created?.id) throw new Error("Project was not created.");

    const baseUrl = getBaseUrl();
    return {
      data: {
        id: created.id,
        name: created.name ?? name,
        key: created.key ?? null,
        project_type: created.project_type ?? (args.project_type ?? "general"),
        status: statusObj.name,
        link: `${baseUrl}/worklenz/projects/${created.id}`,
      },
      targetIds: [created.id],
    };
  },
});
