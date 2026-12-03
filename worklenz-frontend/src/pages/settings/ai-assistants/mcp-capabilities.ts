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
