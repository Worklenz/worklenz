'use strict';

// One sample and one list of labelled fields per API object, shared by every trigger,
// action and search that returns it.
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const task = {
  sample: {
    id: id(1),
    key: 'WEB-12',
    task_no: 12,
    name: 'Write the launch email',
    description: '<p>First draft by Friday</p>',
    project: { id: id(2), key: 'WEB', name: 'Website launch' },
    status: { id: id(3), name: 'Done', is_done: true },
    priority: { id: id(4), name: 'High' },
    parent_task_id: null,
    assignees: [{ id: id(5), user_id: id(6), name: 'Sam Perera' }],
    start_date: '2026-12-28',
    end_date: '2026-12-31',
    completed: true,
    completed_at: '2026-12-31T08:00:00.000Z',
    archived: false,
    created_at: '2026-12-28T08:00:00.000Z',
    updated_at: '2026-12-31T08:00:00.000Z',
  },
  outputFields: [
    { key: 'id', label: 'Task ID', type: 'string' },
    { key: 'key', label: 'Task Key', type: 'string' },
    { key: 'task_no', label: 'Task Number', type: 'integer' },
    { key: 'name', label: 'Task Name', type: 'string' },
    { key: 'description', label: 'Description (HTML)', type: 'string' },
    { key: 'project__id', label: 'Project ID', type: 'string' },
    { key: 'project__key', label: 'Project Key', type: 'string' },
    { key: 'project__name', label: 'Project Name', type: 'string' },
    { key: 'status__id', label: 'Status ID', type: 'string' },
    { key: 'status__name', label: 'Status', type: 'string' },
    { key: 'status__is_done', label: 'Status Is Done', type: 'boolean' },
    { key: 'priority__id', label: 'Priority ID', type: 'string' },
    { key: 'priority__name', label: 'Priority', type: 'string' },
    { key: 'parent_task_id', label: 'Parent Task ID', type: 'string' },
    { key: 'assignees[]id', label: 'Assignee ID', type: 'string' },
    { key: 'assignees[]user_id', label: 'Assignee User ID', type: 'string' },
    { key: 'assignees[]name', label: 'Assignee Name', type: 'string' },
    { key: 'start_date', label: 'Start Date', type: 'string' },
    { key: 'end_date', label: 'Due Date', type: 'string' },
    { key: 'completed', label: 'Completed', type: 'boolean' },
    { key: 'completed_at', label: 'Completed At', type: 'datetime' },
    { key: 'archived', label: 'Archived', type: 'boolean' },
    { key: 'created_at', label: 'Created At', type: 'datetime' },
    { key: 'updated_at', label: 'Updated At', type: 'datetime' },
  ],
};

const project = {
  sample: {
    id: id(2),
    key: 'WEB',
    name: 'Website launch',
    color: '#1890ff',
    status: { id: id(7), name: 'In Progress' },
    client: { id: id(8), name: 'Acme' },
    owner: { id: id(6), name: 'Sam Perera' },
    start_date: '2026-12-01',
    end_date: '2027-01-31',
    archived: false,
    created_at: '2026-12-01T08:00:00.000Z',
    updated_at: '2026-12-31T08:00:00.000Z',
  },
  outputFields: [
    { key: 'id', label: 'Project ID', type: 'string' },
    { key: 'key', label: 'Project Key', type: 'string' },
    { key: 'name', label: 'Project Name', type: 'string' },
    { key: 'color', label: 'Color', type: 'string' },
    { key: 'status__id', label: 'Status ID', type: 'string' },
    { key: 'status__name', label: 'Status', type: 'string' },
    { key: 'client__id', label: 'Client ID', type: 'string' },
    { key: 'client__name', label: 'Client Name', type: 'string' },
    { key: 'owner__id', label: 'Owner User ID', type: 'string' },
    { key: 'owner__name', label: 'Owner Name', type: 'string' },
    { key: 'start_date', label: 'Start Date', type: 'string' },
    { key: 'end_date', label: 'End Date', type: 'string' },
    { key: 'archived', label: 'Archived', type: 'boolean' },
    { key: 'created_at', label: 'Created At', type: 'datetime' },
    { key: 'updated_at', label: 'Updated At', type: 'datetime' },
  ],
};

const timeLog = {
  sample: {
    id: id(9),
    task: { id: id(1), key: 'WEB-12', name: 'Write the launch email' },
    project: { id: id(2), name: 'Website launch' },
    user: { id: id(6), name: 'Sam Perera' },
    seconds: 5400,
    description: 'First draft',
    logged_by_timer: false,
    logged_at: '2026-12-31T08:00:00.000Z',
    created_at: '2026-12-31T08:00:00.000Z',
    updated_at: '2026-12-31T08:00:00.000Z',
  },
  outputFields: [
    { key: 'id', label: 'Time Log ID', type: 'string' },
    { key: 'task__id', label: 'Task ID', type: 'string' },
    { key: 'task__key', label: 'Task Key', type: 'string' },
    { key: 'task__name', label: 'Task Name', type: 'string' },
    { key: 'project__id', label: 'Project ID', type: 'string' },
    { key: 'project__name', label: 'Project Name', type: 'string' },
    { key: 'user__id', label: 'User ID', type: 'string' },
    { key: 'user__name', label: 'User Name', type: 'string' },
    { key: 'seconds', label: 'Time in Seconds', type: 'integer' },
    { key: 'description', label: 'Description', type: 'string' },
    { key: 'logged_by_timer', label: 'Logged by Timer', type: 'boolean' },
    { key: 'logged_at', label: 'Logged At', type: 'datetime' },
    { key: 'created_at', label: 'Created At', type: 'datetime' },
    { key: 'updated_at', label: 'Updated At', type: 'datetime' },
  ],
};

const comment = {
  sample: {
    id: id(10),
    task_id: id(1),
    project_id: id(2),
    content: 'The draft is ready.',
    author: { id: id(6), team_member_id: id(5), name: 'Sam Perera' },
    created_at: '2026-12-31T08:00:00.000Z',
    updated_at: '2026-12-31T08:00:00.000Z',
  },
  outputFields: [
    { key: 'id', label: 'Comment ID', type: 'string' },
    { key: 'task_id', label: 'Task ID', type: 'string' },
    { key: 'project_id', label: 'Project ID', type: 'string' },
    { key: 'content', label: 'Comment', type: 'string' },
    { key: 'author__id', label: 'Author User ID', type: 'string' },
    { key: 'author__team_member_id', label: 'Author Member ID', type: 'string' },
    { key: 'author__name', label: 'Author Name', type: 'string' },
    { key: 'created_at', label: 'Created At', type: 'datetime' },
    { key: 'updated_at', label: 'Updated At', type: 'datetime' },
  ],
};

const client = {
  sample: {
    id: id(8),
    name: 'Acme',
    status: 'active',
    created_at: '2026-12-01T08:00:00.000Z',
    updated_at: '2026-12-01T08:00:00.000Z',
  },
  outputFields: [
    { key: 'id', label: 'Client ID', type: 'string' },
    { key: 'name', label: 'Client Name', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
    { key: 'created_at', label: 'Created At', type: 'datetime' },
    { key: 'updated_at', label: 'Updated At', type: 'datetime' },
  ],
};

const member = {
  sample: {
    id: id(5),
    user_id: id(6),
    name: 'Sam Perera',
    email: 'sam@example.com',
    role: 'Member',
    active: true,
    created_at: '2026-12-01T08:00:00.000Z',
  },
  outputFields: [
    { key: 'id', label: 'Member ID', type: 'string' },
    { key: 'user_id', label: 'User ID', type: 'string' },
    { key: 'name', label: 'Member Name', type: 'string' },
    { key: 'email', label: 'Email', type: 'string' },
    { key: 'role', label: 'Role', type: 'string' },
    { key: 'active', label: 'Active', type: 'boolean' },
    { key: 'created_at', label: 'Created At', type: 'datetime' },
  ],
};

module.exports = { client, comment, member, project, task, timeLog };
