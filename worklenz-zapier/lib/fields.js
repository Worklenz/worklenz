'use strict';

const projectField = extra => ({
  key: 'project_id',
  label: 'Project',
  type: 'string',
  dynamic: 'project_list.id.name',
  search: 'find_project.id',
  ...extra,
});

const taskField = extra => ({
  key: 'task_id',
  label: 'Task',
  type: 'string',
  required: true,
  dynamic: 'task_list.id.name',
  search: 'find_task.id',
  ...extra,
});

/** Only narrows the dropdowns below it. The API finds the task from its ID alone. */
const projectForDropdowns = helpText => projectField({ required: false, helpText });

const partialMatchField = {
  key: 'allow_partial',
  label: 'Include Partial Matches',
  type: 'boolean',
  default: 'false',
  required: false,
  helpText:
    'Choose yes to also find names that only contain your text. The newest match is used first.',
};

module.exports = { partialMatchField, projectField, projectForDropdowns, taskField };
