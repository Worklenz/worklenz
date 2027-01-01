'use strict';

const { MAX_PAGES, listItems } = require('../lib/api');
const { projectField } = require('../lib/fields');
const resources = require('../lib/resources');

const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_DAYS = 30;

/** A test in the Zap editor looks further back, so quiet teams still see their own data. */
const getSince = bundle =>
  bundle.meta?.isLoadingSample
    ? '2000-01-01T00:00:00.000Z'
    : new Date(Date.now() - LOOKBACK_DAYS * DAY_MS).toISOString();

/**
 * `primary` lists the fields that make an item new. Zapier runs a Zap once per combination,
 * so a task that changes again needs its time in there, not only its ID.
 */
const buildTrigger = ({
  key,
  noun,
  label,
  description,
  path,
  resource,
  primary = ['id'],
  sinceParam,
  filterByProject = true,
  keep = () => true,
}) => ({
  key,
  noun,
  display: { label, description },
  operation: {
    type: 'polling',
    inputFields: filterByProject
      ? [projectField({ required: false, helpText: 'Leave empty to include every project.' })]
      : [],
    perform: async (z, bundle) => {
      const items = await listItems(
        z,
        bundle,
        path,
        {
          ...(filterByProject && { project_id: bundle.inputData.project_id }),
          ...(sinceParam && { [sinceParam]: getSince(bundle) }),
        },
        // Zapier remembers these as already seen when a Zap is turned on. Remembering more
        // stops an older item from looking new after a newer one is deleted.
        { maxPages: bundle.meta?.isPopulatingDedupe ? MAX_PAGES : 1 }
      );
      return items.filter(keep);
    },
    sample: resource.sample,
    outputFields: resource.outputFields.map(field =>
      primary.includes(field.key) ? { ...field, primary: true } : field
    ),
  },
});

const triggers = [
  buildTrigger({
    key: 'new_task',
    noun: 'Task',
    label: 'New Task',
    description: 'Triggers when a new task is created.',
    path: '/tasks',
    resource: resources.task,
    sinceParam: 'created_since',
  }),
  buildTrigger({
    key: 'task_updated',
    noun: 'Task',
    label: 'Task Updated',
    description: 'Triggers when an existing task is changed.',
    path: '/tasks',
    resource: resources.task,
    primary: ['id', 'updated_at'],
    sinceParam: 'updated_since',
    // A task nobody has changed since it was created belongs to New Task.
    keep: task => task.updated_at !== task.created_at,
  }),
  buildTrigger({
    key: 'task_completed',
    noun: 'Task',
    label: 'Task Completed',
    description: 'Triggers when a task is completed.',
    path: '/tasks',
    resource: resources.task,
    primary: ['id', 'completed_at'],
    sinceParam: 'completed_since',
    keep: task => task.completed,
  }),
  buildTrigger({
    key: 'new_project',
    noun: 'Project',
    label: 'New Project',
    description: 'Triggers when a new project is created.',
    path: '/projects',
    resource: resources.project,
    filterByProject: false,
  }),
  buildTrigger({
    key: 'new_time_log',
    noun: 'Time Log',
    label: 'New Time Log',
    description: 'Triggers when time is logged on a task.',
    path: '/time-logs',
    resource: resources.timeLog,
    // Without this the newest work date comes first, and a backdated log can be missed.
    sinceParam: 'created_since',
  }),
];

module.exports = Object.fromEntries(triggers.map(trigger => [trigger.key, trigger]));
