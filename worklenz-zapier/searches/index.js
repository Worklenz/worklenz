'use strict';

const { MAX_PAGES, listItems } = require('../lib/api');
const { partialMatchField, projectField } = require('../lib/fields');
const resources = require('../lib/resources');

const MAX_RESULTS = 10;
const normalize = value => String(value ?? '').trim().toLowerCase();

/**
 * The API finds every name that contains the text. A Zap often updates whatever is found, so
 * "Acme" must not silently pick "Acme Holdings": only whole matches count unless the user
 * asks for partial ones.
 */
const buildSearch = ({
  key,
  noun,
  label,
  description,
  path,
  resource,
  matchOn,
  queryField,
  inputFields = [],
  getParams = () => ({}),
}) => ({
  key,
  noun,
  display: { label, description },
  operation: {
    inputFields: [
      { key: 'query', type: 'string', required: true, ...queryField },
      ...inputFields,
      partialMatchField,
    ],
    perform: async (z, bundle) => {
      const query = normalize(bundle.inputData.query);
      if (!query) return [];
      const isExact = item => matchOn.some(field => normalize(item[field]) === query);

      // Newest first, so "WEB-1" can sit behind many pages of WEB-10, WEB-100 and so on.
      const items = await listItems(
        z,
        bundle,
        path,
        { search: String(bundle.inputData.query).trim(), ...getParams(bundle) },
        { maxPages: MAX_PAGES, isDone: page => page.some(isExact) }
      );
      const exact = items.filter(isExact);
      const allowPartial = [true, 'true'].includes(bundle.inputData.allow_partial);
      const partial = allowPartial ? items.filter(item => !isExact(item)) : [];
      return [...exact, ...partial].slice(0, MAX_RESULTS);
    },
    sample: resource.sample,
    outputFields: resource.outputFields,
  },
});

const searches = [
  buildSearch({
    key: 'find_task',
    noun: 'Task',
    label: 'Find Task',
    description: 'Finds a task by its name or key.',
    path: '/tasks',
    resource: resources.task,
    matchOn: ['name', 'key'],
    queryField: { label: 'Task Name or Key', helpText: 'For example, WEB-12.' },
    inputFields: [
      projectField({ required: false, helpText: 'Leave empty to search every project.' }),
    ],
    getParams: bundle => ({ project_id: bundle.inputData.project_id }),
  }),
  buildSearch({
    key: 'find_project',
    noun: 'Project',
    label: 'Find Project',
    description: 'Finds a project by its name or key.',
    path: '/projects',
    resource: resources.project,
    matchOn: ['name', 'key'],
    queryField: { label: 'Project Name or Key' },
  }),
  buildSearch({
    key: 'find_client',
    noun: 'Client',
    label: 'Find Client',
    description: 'Finds a client by name.',
    path: '/clients',
    resource: resources.client,
    matchOn: ['name'],
    queryField: { label: 'Client Name' },
  }),
  buildSearch({
    key: 'find_member',
    noun: 'Member',
    label: 'Find Member',
    description: 'Finds a team member by name or email.',
    path: '/members',
    resource: resources.member,
    matchOn: ['name', 'email'],
    queryField: { label: 'Member Name or Email' },
  }),
];

module.exports = Object.fromEntries(searches.map(search => [search.key, search]));
