import { IToolDefinition } from "./types";
import { listProjects }     from "./list-projects";
import { getProject }       from "./get-project";
import { searchTasks }      from "./search-tasks";
import { getTask }          from "./get-task";
import { getMyTime }        from "./get-my-time";
import { getProjectBudget } from "./get-project-budget";
import { createTask }       from "./create-task";
import { updateTaskStatus } from "./update-task-status";
import { logTime }          from "./log-time";
import { addComment }       from "./add-comment";

export const TOOLS = [
  // Read tools
  listProjects,
  getProject,
  searchTasks,
  getTask,
  getMyTime,
  getProjectBudget,
  // Write tools
  createTask,
  updateTaskStatus,
  logTime,
  addComment,
] as unknown as IToolDefinition[];

export const TOOL_SCOPES: Record<string, IToolDefinition["scope"]> = Object.fromEntries(
  TOOLS.map((tool) => [tool.name, tool.scope])
);
