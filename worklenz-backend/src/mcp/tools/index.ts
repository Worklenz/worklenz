import { IToolDefinition } from "./types";
import { listProjects }       from "./list-projects";
import { getProject }         from "./get-project";
import { listProjectMembers } from "./list-project-members";
import { listProjectTasks }   from "./list-project-tasks";
import { getMyTasks }         from "./get-my-tasks";
import { searchTasks }        from "./search-tasks";
import { getTask }            from "./get-task";
import { listSubtasks }       from "./list-subtasks";
import { listPhases }         from "./list-phases";
import { getMyTime }          from "./get-my-time";
import { listTimeLogs }       from "./list-time-logs";
import { getProjectBudget }   from "./get-project-budget";
import { getMyNotifications } from "./get-my-notifications";
import { getMyTodos }         from "./get-my-todos";
import { createProject }      from "./create-project";
import { createTask }         from "./create-task";
import { updateTask }         from "./update-task";
import { updateTaskStatus }   from "./update-task-status";
import { deleteTask }         from "./delete-task";
import { createPhase }        from "./create-phase";
import { updatePhase }        from "./update-phase";
import { deletePhase }        from "./delete-phase";
import { manageSprint }       from "./manage-sprint";
import { logTime }            from "./log-time";
import { addComment }         from "./add-comment";
import { manageTodo }         from "./manage-todo";

export const TOOLS = [
  // Read tools
  listProjects,
  getProject,
  listProjectMembers,
  listProjectTasks,
  getMyTasks,
  searchTasks,
  getTask,
  listSubtasks,
  listPhases,
  getMyTime,
  listTimeLogs,
  getProjectBudget,
  getMyNotifications,
  getMyTodos,
  // Write tools
  createProject,
  createTask,
  updateTask,
  updateTaskStatus,
  deleteTask,
  createPhase,
  updatePhase,
  deletePhase,
  manageSprint,
  logTime,
  addComment,
  manageTodo,
] as unknown as IToolDefinition[];

export const TOOL_SCOPES: Record<string, IToolDefinition["scope"]> = Object.fromEntries(
  TOOLS.map((tool) => [tool.name, tool.scope])
);
