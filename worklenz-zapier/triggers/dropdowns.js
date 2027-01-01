'use strict';

const { PAGE_SIZE, request } = require('../lib/api');

/** Hidden triggers that fill the dropdowns of other fields. */
const buildDropdown = ({ key, noun, getRequest, toItem = item => item, canPaginate = true }) => ({
  key,
  noun,
  display: {
    label: `${noun} List`,
    description: `Triggers when the ${noun.toLowerCase()} dropdown is opened.`,
    hidden: true,
  },
  operation: {
    type: 'polling',
    canPaginate,
    perform: async (z, bundle) => {
      const { path, params = {} } = getRequest(z, bundle);
      if (!canPaginate) {
        const response = await request(z, bundle, { path, params });
        return response.data.map(toItem);
      }
      let cursor;
      if (bundle.meta?.page > 0) {
        cursor = await z.cursor.get();
        if (!cursor) return [];
      }
      const response = await request(z, bundle, {
        path,
        params: { ...params, limit: PAGE_SIZE, cursor },
      });
      await z.cursor.set(response.next_cursor || '');
      return response.data.map(toItem);
    },
    sample: { id: '00000000-0000-4000-8000-000000000001', name: `Example ${noun.toLowerCase()}` },
  },
});

const dropdowns = [
  buildDropdown({ key: 'project_list', noun: 'Project', getRequest: () => ({ path: '/projects' }) }),
  buildDropdown({ key: 'client_list', noun: 'Client', getRequest: () => ({ path: '/clients' }) }),
  buildDropdown({
    key: 'member_list',
    noun: 'Member',
    getRequest: (z, bundle) => ({
      path: '/members',
      params: { project_id: bundle.inputData.project_id },
    }),
    // Someone who was invited but has not joined yet may have no name.
    toItem: member => ({ ...member, name: member.name || member.email || member.id }),
  }),
  buildDropdown({
    key: 'task_list',
    noun: 'Task',
    getRequest: (z, bundle) => ({
      path: '/tasks',
      params: { project_id: bundle.inputData.project_id },
    }),
    toItem: task => ({ ...task, name: `${task.key} ${task.name}` }),
  }),
  buildDropdown({
    key: 'status_list',
    noun: 'Status',
    canPaginate: false,
    getRequest: (z, bundle) => {
      const projectId = bundle.inputData.project_id;
      if (!projectId) {
        throw new z.errors.Error('Choose a project first.', 'missing_project', 400);
      }
      return { path: `/projects/${encodeURIComponent(projectId)}/statuses` };
    },
  }),
  buildDropdown({
    key: 'priority_list',
    noun: 'Priority',
    canPaginate: false,
    getRequest: () => ({ path: '/priorities' }),
  }),
  buildDropdown({
    key: 'template_list',
    noun: 'Template',
    canPaginate: false,
    getRequest: () => ({ path: '/project-templates' }),
  }),
];

module.exports = Object.fromEntries(dropdowns.map(dropdown => [dropdown.key, dropdown]));
