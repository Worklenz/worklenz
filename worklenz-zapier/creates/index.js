'use strict';

const { request, withoutBlanks } = require('../lib/api');
const { projectField, projectForDropdowns, taskField } = require('../lib/fields');
const resources = require('../lib/resources');
const { toDateOnly, toDateTime, toList } = require('../lib/values');

const taskPath = bundle => `/tasks/${encodeURIComponent(bundle.inputData.task_id)}`;

const statusField = {
  key: 'status_id',
  label: 'Status',
  type: 'string',
  required: false,
  dynamic: 'status_list.id.name',
};
const priorityField = {
  key: 'priority_id',
  label: 'Priority',
  type: 'string',
  required: false,
  dynamic: 'priority_list.id.name',
};
const assigneesField = helpText => ({
  key: 'assignee_ids',
  label: 'Assignees',
  type: 'string',
  list: true,
  required: false,
  dynamic: 'member_list.id.name',
  search: 'find_member.id',
  helpText,
});
const startDateField = { key: 'start_date', label: 'Start Date', type: 'datetime', required: false };
const dueDateField = { key: 'end_date', label: 'Due Date', type: 'datetime', required: false };

/** The fields that create and update have in common. */
const getTaskBody = (z, { inputData }) =>
  withoutBlanks({
    name: inputData.name,
    description: inputData.description,
    status_id: inputData.status_id,
    priority_id: inputData.priority_id,
    assignee_ids: toList(inputData.assignee_ids),
    start_date: toDateOnly(z, inputData.start_date, 'Start Date'),
    end_date: toDateOnly(z, inputData.end_date, 'Due Date'),
  });

// No Idempotency-Key is sent: Zapier gives a step no ID that stays the same when it is
// replayed, and one made from the input would swallow two tasks that are meant to be equal.
const buildCreate = ({ key, noun, label, description, inputFields, resource, perform }) => ({
  key,
  noun,
  display: { label, description },
  operation: {
    inputFields,
    perform,
    sample: resource.sample,
    outputFields: resource.outputFields,
  },
});

const creates = [
  buildCreate({
    key: 'create_task',
    noun: 'Task',
    label: 'Create Task',
    description: 'Creates a new task in a project.',
    resource: resources.task,
    inputFields: [
      projectField({ required: true }),
      { key: 'name', label: 'Task Name', type: 'string', required: true },
      { key: 'description', label: 'Description', type: 'text', required: false },
      statusField,
      priorityField,
      assigneesField('Only members of the project can be assigned.'),
      startDateField,
      dueDateField,
      {
        key: 'parent_task_id',
        label: 'Parent Task',
        type: 'string',
        required: false,
        dynamic: 'task_list.id.name',
        search: 'find_task.id',
        helpText: 'Choose a task to create this one as its subtask.',
      },
    ],
    perform: (z, bundle) =>
      request(z, bundle, {
        method: 'POST',
        path: '/tasks',
        body: {
          ...getTaskBody(z, bundle),
          ...withoutBlanks({
            project_id: bundle.inputData.project_id,
            parent_task_id: bundle.inputData.parent_task_id,
          }),
        },
      }),
  }),
  buildCreate({
    key: 'update_task',
    noun: 'Task',
    label: 'Update Task',
    description: 'Updates an existing task. Fields you leave empty stay as they are.',
    resource: resources.task,
    inputFields: [
      projectForDropdowns('Choose the project of the task to fill the lists below.'),
      taskField(),
      { key: 'name', label: 'Task Name', type: 'string', required: false },
      { key: 'description', label: 'Description', type: 'text', required: false },
      statusField,
      priorityField,
      assigneesField(
        'This replaces everyone who is assigned now. Only members of the project can be assigned.'
      ),
      startDateField,
      dueDateField,
    ],
    perform: (z, bundle) =>
      request(z, bundle, {
        method: 'PATCH',
        path: taskPath(bundle),
        body: getTaskBody(z, bundle),
      }),
  }),
  buildCreate({
    key: 'create_project',
    noun: 'Project',
    label: 'Create Project',
    description: 'Creates a new project. Your API key must belong to an owner or admin.',
    resource: resources.project,
    inputFields: [
      { key: 'name', label: 'Project Name', type: 'string', required: true },
      {
        key: 'template_id',
        label: 'Template',
        type: 'string',
        required: false,
        dynamic: 'template_list.id.name',
        helpText: 'Choose a project template to copy its tasks and settings.',
      },
      {
        key: 'client_id',
        label: 'Client',
        type: 'string',
        required: false,
        dynamic: 'client_list.id.name',
        search: 'find_client.id',
      },
      {
        key: 'key',
        label: 'Project Key',
        type: 'string',
        required: false,
        helpText: 'Up to 5 letters or digits, such as WEB. Leave empty to let Worklenz choose.',
      },
      startDateField,
      { ...dueDateField, label: 'End Date' },
      { key: 'notes', label: 'Notes', type: 'text', required: false },
    ],
    perform: (z, bundle) => {
      const { inputData } = bundle;
      return request(z, bundle, {
        method: 'POST',
        path: '/projects',
        body: withoutBlanks({
          name: inputData.name,
          template_id: inputData.template_id,
          client_id: inputData.client_id,
          key: inputData.key,
          start_date: toDateOnly(z, inputData.start_date, 'Start Date'),
          end_date: toDateOnly(z, inputData.end_date, 'End Date'),
          notes: inputData.notes,
        }),
      });
    },
  }),
  buildCreate({
    key: 'add_comment',
    noun: 'Comment',
    label: 'Add Comment',
    description: 'Adds a comment to a task.',
    resource: resources.comment,
    inputFields: [
      projectForDropdowns('Choose a project to show only its tasks below.'),
      taskField(),
      {
        key: 'content',
        label: 'Comment',
        type: 'text',
        required: true,
        helpText: 'The comment is posted as the owner of the API key.',
      },
    ],
    perform: (z, bundle) =>
      request(z, bundle, {
        method: 'POST',
        path: `${taskPath(bundle)}/comments`,
        body: { content: bundle.inputData.content },
      }),
  }),
  buildCreate({
    key: 'log_time',
    noun: 'Time Log',
    label: 'Log Time',
    description: 'Logs time on a task for the owner of the API key.',
    resource: resources.timeLog,
    inputFields: [
      projectForDropdowns('Choose a project to show only its tasks below.'),
      taskField(),
      {
        key: 'minutes',
        label: 'Time in Minutes',
        type: 'number',
        required: true,
        helpText: 'For example, 90 for an hour and a half.',
      },
      { key: 'description', label: 'Description', type: 'text', required: false },
      {
        key: 'logged_at',
        label: 'Date and Time',
        type: 'datetime',
        required: false,
        helpText: 'Leave empty to use the current time.',
      },
    ],
    perform: (z, bundle) => {
      const { inputData } = bundle;
      const seconds = Math.round(Number(inputData.minutes) * 60);
      if (!(seconds > 0)) {
        throw new z.errors.Error('Time in Minutes must be more than 0.', 'invalid_minutes', 400);
      }
      return request(z, bundle, {
        method: 'POST',
        path: `${taskPath(bundle)}/time-logs`,
        body: withoutBlanks({
          seconds,
          description: inputData.description,
          logged_at: toDateTime(z, inputData.logged_at, 'Date and Time'),
        }),
      });
    },
  }),
];

module.exports = Object.fromEntries(creates.map(create => [create.key, create]));
