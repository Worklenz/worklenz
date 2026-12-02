import { McpScope } from "./types";

interface IMcpRoute {
  method: string;
  pattern: RegExp;
  scope: McpScope;
}

// A bearer token can reach only these routes. Anything else is refused before routing.
const MCP_ROUTES: IMcpRoute[] = [
  // MCP transport
  { method: "POST",   pattern: /^\/mcp$/, scope: "read" },
  { method: "GET",    pattern: /^\/mcp$/, scope: "read" },
  { method: "DELETE", pattern: /^\/mcp$/, scope: "read" },

  // list_projects
  { method: "GET", pattern: /^\/api\/v1\/projects$/,         scope: "read" },
  { method: "GET", pattern: /^\/api\/v1\/project-statuses$/, scope: "read" },
  { method: "GET", pattern: /^\/api\/v1\/clients$/,           scope: "read" },

  // get_project
  { method: "GET", pattern: /^\/api\/v1\/projects\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, scope: "read" },
  { method: "GET", pattern: /^\/api\/v1\/projects\/overview\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, scope: "read" },

  // search_tasks
  { method: "GET", pattern: /^\/api\/v1\/tasks\/quick-search$/, scope: "read" },

  // get_task
  { method: "GET", pattern: /^\/api\/v1\/tasks\/info$/, scope: "read" },
  { method: "GET", pattern: /^\/api\/v1\/task-comments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, scope: "read" },

  // get_my_time
  { method: "GET", pattern: /^\/api\/v1\/task-time-log\/my-summary$/, scope: "read" },

  // get_project_budget
  { method: "GET", pattern: /^\/api\/v1\/project-finance\/project\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/tasks$/, scope: "read" },

  // update_task_status — needs statuses list for name→id resolution
  { method: "GET", pattern: /^\/api\/v1\/statuses$/, scope: "read" },
  { method: "PUT", pattern: /^\/api\/v1\/tasks\/status\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, scope: "write" },

  // create_task
  { method: "POST", pattern: /^\/api\/v1\/tasks$/, scope: "write" },

  // log_time
  { method: "POST", pattern: /^\/api\/v1\/task-time-log$/, scope: "write" },

  // add_comment
  { method: "POST", pattern: /^\/api\/v1\/task-comments$/, scope: "write" },
];

export const findMcpRoute = (method: string, url: string): IMcpRoute | null => {
  const path = url.split("?")[0].replace(/\/+$/, "");
  return MCP_ROUTES.find((route) => route.method === method.toUpperCase() && route.pattern.test(path)) ?? null;
};
