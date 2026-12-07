import { McpScope } from '@/types/mcp/mcp-oauth.types';

export interface IMcpCapability {
  key: string;
  access: McpScope;
  title: string;
  prompt: string;
  /** MCP tools behind this goal. A test fails when a tool is not listed under any goal. */
  tools: string[];
  featured?: boolean;
}

/** What users can ask a connected assistant for, in everyday terms. */
export const MCP_CAPABILITIES: IMcpCapability[] = [
  {
    key: 'planDay',
    access: 'read',
    title: 'Plan my day',
    prompt: "What's overdue or due this week?",
    tools: ['get_my_tasks', 'get_my_notifications', 'get_my_todos'],
    featured: true,
  },
  {
    key: 'checkProject',
    access: 'read',
    title: 'Check on a project',
    prompt: 'Summarize the progress on [project name].',
    tools: [
      'list_projects',
      'get_project',
      'list_phases',
      'list_project_tasks',
      'list_project_members',
    ],
    featured: true,
  },
  {
    key: 'findThings',
    access: 'read',
    title: 'Find things',
    prompt: 'Find tasks about [topic].',
    tools: ['search_tasks', 'get_task', 'list_subtasks'],
    featured: true,
  },
  {
    key: 'timeBudget',
    access: 'read',
    title: 'Review time and budget',
    prompt: 'How much time did I log this week?',
    tools: ['get_my_time', 'list_time_logs', 'get_project_budget'],
  },
  {
    key: 'manageWork',
    access: 'write',
    title: 'Create and update work',
    prompt: 'Add a task to [project name] to fix the home page, due Friday.',
    tools: ['create_project', 'create_task', 'update_task', 'update_task_status', 'delete_task'],
    featured: true,
  },
  {
    key: 'planSprints',
    access: 'write',
    title: 'Plan phases and sprints',
    prompt: 'Create a one-week sprint in [project name] starting Monday.',
    tools: ['create_phase', 'update_phase', 'delete_phase', 'manage_sprint'],
  },
  {
    key: 'keepRecords',
    access: 'write',
    title: 'Keep records',
    prompt: 'Log 2 hours on [task name] and add a comment about what was done.',
    tools: ['log_time', 'add_comment'],
    featured: true,
  },
  {
    key: 'todos',
    access: 'write',
    title: 'Manage my to-dos',
    prompt: "Add 'Call the client' to my to-do list.",
    tools: ['manage_todo'],
  },
];

/** One line per tool, listed under its goal in the settings page. */
export const MCP_ACTION_LABELS: Record<string, string> = {
  get_my_tasks: 'See your tasks',
  get_my_notifications: 'Check your notifications',
  get_my_todos: 'See your to-do list',
  list_projects: 'List projects',
  get_project: 'View project details',
  list_phases: 'List phases and sprints',
  list_project_tasks: "List a project's tasks",
  list_project_members: 'List project members',
  search_tasks: 'Search tasks',
  get_task: 'View task details',
  list_subtasks: 'List subtasks',
  get_my_time: 'See your logged time',
  list_time_logs: 'List time logs',
  get_project_budget: 'View a project budget',
  create_project: 'Create a project',
  create_task: 'Create a task',
  update_task: 'Edit a task',
  update_task_status: 'Change a task status',
  delete_task: 'Permanently delete a task',
  create_phase: 'Create a phase or sprint',
  update_phase: 'Edit a phase or sprint',
  delete_phase: 'Delete a phase or sprint',
  manage_sprint: 'Start or complete a sprint',
  log_time: 'Log time on a task',
  add_comment: 'Comment on a task',
  manage_todo: 'Add or complete a to-do',
};

export const MCP_ACTION_COUNT = MCP_CAPABILITIES.reduce(
  (total, capability) => total + capability.tools.length,
  0
);
