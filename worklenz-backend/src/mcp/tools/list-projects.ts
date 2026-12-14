import { z } from "zod";
import { getBaseUrl } from "../../cron_jobs/helpers";
import { IApiClient } from "../api-client";
import { defineTool, ToolInputError } from "./types";

const DEFAULT_LIMIT = 25;
const MAX_CLIENT_PAGES = 20;

interface IProjectRow {
  id: string;
  name: string;
  status: string | null;
  client_name: string | null;
  project_owner: string | null;
}

const encodeCursor = (page: number, size: number): string =>
  Buffer.from(JSON.stringify({ p: page, s: size })).toString("base64url");

const decodeCursor = (cursor: string | undefined): { page: number; size?: number } => {
  if (!cursor) return { page: 1 };
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Number.isInteger(parsed.p) && parsed.p >= 1 && parsed.p <= 10_000) {
      const size = Number.isInteger(parsed.s) && parsed.s >= 1 && parsed.s <= 100 ? parsed.s : undefined;
      return { page: parsed.p, size };
    }
  } catch {
    // falls through to the error below
  }
  throw new ToolInputError("That cursor is not valid. Call list_projects again without a cursor.");
};

const resolveStatusId = async (api: IApiClient, name: string): Promise<string> => {
  const statuses = await api.get<Array<{ id: string; name: string }>>("/api/v1/project-statuses");
  const match = statuses.find((status) => status.name.toLowerCase() === name.trim().toLowerCase());
  if (!match) throw new ToolInputError(`Unknown status "${name}". Valid statuses: ${statuses.map((s) => s.name).join(", ")}.`);
  return match.id;
};

const resolveClientIds = async (api: IApiClient, name: string): Promise<string[]> => {
  const ids: string[] = [];
  const pageSize = 100;
  for (let index = 1; index <= MAX_CLIENT_PAGES; index++) {
    const result = await api.get<{ total?: number | string; data: Array<{ id: string }> }>("/api/v1/clients", {
      search: name.trim(),
      size: pageSize,
      index,
    });
    const rows = result?.data ?? [];
    for (const client of rows) ids.push(client.id);
    const total = Number(result?.total) || rows.length;
    if (rows.length < pageSize || ids.length >= total) return ids;
  }
  // Filtering on a partial list would silently hide projects.
  throw new ToolInputError(`Too many clients match "${name}". Use a more specific client name.`);
};

export const listProjects = defineTool({
  name: "list_projects",
  scope: "read",
  title: "List projects",
  description:
    "Lists the projects you can access in Worklenz, with id, name, client, status and owner. " +
    "Filter by status name, client name or text in the project name. Returns up to 25 projects by default " +
    "(maximum 100); pass next_cursor as cursor to get the next page.",
  inputSchema: {
    status: z.string().max(100).optional().describe("Project status name, for example \"In Progress\"."),
    client: z.string().max(100).optional().describe("Client name (partial match)."),
    search: z.string().max(100).optional().describe("Text to find in the project name."),
    limit: z.number().int().min(1).max(100).optional().describe("Maximum projects to return (default 25)."),
    cursor: z.string().max(200).optional().describe("Cursor from a previous call's next_cursor."),
  },
  run: async ({ api }, args) => {
    const decoded = decodeCursor(args.cursor);
    if (args.limit && decoded.size && args.limit !== decoded.size) {
      throw new ToolInputError(`Keep limit at ${decoded.size} (or omit it) when using this cursor, or call again without a cursor.`);
    }
    const size = args.limit ?? decoded.size ?? DEFAULT_LIMIT;
    const page = decoded.page;

    const statusId = args.status ? await resolveStatusId(api, args.status) : undefined;
    let clientIds: string[] | undefined;
    if (args.client) {
      clientIds = await resolveClientIds(api, args.client);
      if (!clientIds.length) return { data: { projects: [], total: 0, note: `No client matches "${args.client}".` } };
    }

    const result = await api.get<{ total: number | string; data: IProjectRow[] }>("/api/v1/projects", {
      size,
      index: page,
      search: args.search,
      statuses: statusId,
      clients: clientIds?.join(" "),
    });

    const total = Number(result?.total) || 0;
    const rows = result?.data ?? [];
    const baseUrl = getBaseUrl();

    return {
      data: {
        projects: rows.map((project) => ({
          id: project.id,
          name: project.name,
          client: project.client_name ?? null,
          status: project.status ?? null,
          owner: project.project_owner ?? null,
          link: `${baseUrl}/worklenz/projects/${project.id}`,
        })),
        total,
        ...(page * size < total ? { next_cursor: encodeCursor(page + 1, size) } : {}),
      },
      targetIds: rows.map((project) => project.id),
    };
  },
});
