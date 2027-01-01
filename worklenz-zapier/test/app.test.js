'use strict';

const assert = require('node:assert/strict');
const { afterEach, before, describe, it } = require('node:test');
const nock = require('nock');
const zapier = require('zapier-platform-core');

const App = require('../index');
const resources = require('../lib/resources');

const appTester = zapier.createAppTester(App);
const SERVER = 'https://worklenz.test';
const PROJECT = '00000000-0000-4000-8000-000000000002';
const TASK = '00000000-0000-4000-8000-000000000001';

const makeBundle = (inputData = {}, extra = {}) => ({
  authData: { api_key: 'wlz_pat_test', server_url: SERVER },
  inputData,
  ...extra,
});
const mockApi = () => nock(SERVER, { reqheaders: { authorization: 'Bearer wlz_pat_test' } });
const task = overrides => ({ ...resources.task.sample, ...overrides });
const page = (data, next_cursor = null) => ({ data, next_cursor });
const trigger = (key, bundle) => appTester(App.triggers[key].operation.perform, bundle);
// z.cursor needs a Zapier deploy key outside Zapier, so dropdown tests keep the cursor here.
const cursorStore = { value: undefined };
const dropdown = (key, inputData = {}, pageNumber = 0) =>
  appTester(
    (z, bundle) => {
      z.cursor = {
        get: async () => cursorStore.value,
        set: async value => {
          cursorStore.value = value;
        },
      };
      return App.triggers[key].operation.perform(z, bundle);
    },
    makeBundle(inputData, { meta: { page: pageNumber } })
  );
const search = (key, inputData) =>
  appTester(App.searches[key].operation.perform, makeBundle(inputData));
const create = (key, inputData) =>
  appTester(App.creates[key].operation.perform, makeBundle(inputData));

before(() => nock.disableNetConnect());
afterEach(() => {
  const pending = nock.pendingMocks();
  nock.cleanAll();
  assert.deepEqual(pending, []);
});

describe('definition', () => {
  it('passes the Zapier schema', async () => {
    const { results } = await zapier.createAppHandler(App)({ command: 'validate' }, {});
    assert.deepEqual(results, []);
  });

  it('has a sample value for every labelled output field', () => {
    for (const [name, { sample, outputFields }] of Object.entries(resources)) {
      for (const { key } of outputFields) {
        const value = key
          .split(/__|\[\]/)
          .reduce((current, part) => (Array.isArray(current) ? current[0] : current)?.[part], sample);
        assert.notEqual(value, undefined, `${name}.${key}`);
      }
    }
  });

  it('points every dropdown and search button at something that exists', () => {
    const steps = [App.triggers, App.searches, App.creates].flatMap(group => Object.values(group));
    for (const field of steps.flatMap(step => step.operation.inputFields ?? [])) {
      if (field.dynamic) assert.ok(App.triggers[field.dynamic.split('.')[0]], field.dynamic);
      if (field.search) assert.ok(App.searches[field.search.split('.')[0]], field.search);
    }
  });
});

describe('connection', () => {
  const connect = authData => appTester(App.authentication.test, { authData });

  it('accepts the address with or without /v1 and slashes', async () => {
    for (const server_url of [SERVER, `${SERVER}/`, `${SERVER}/v1`, `${SERVER}/v1/`, 'worklenz.test']) {
      mockApi().get('/v1/me').reply(200, { user: { name: 'Sam' }, team: { name: 'Web' } });
      const me = await connect({ api_key: ' wlz_pat_test ', server_url });
      assert.equal(me.team.name, 'Web');
    }
  });

  it('uses the Worklenz cloud when no address is given', async () => {
    nock('https://api.worklenz.com').get('/v1/me').reply(200, { user: {}, team: {} });
    await connect({ api_key: 'wlz_pat_test' });
  });

  it('never sends the key to an address that is not plain HTTPS', async () => {
    for (const server_url of [
      'http://worklenz.test',
      'ftp://worklenz.test',
      'https://user:pass@worklenz.test',
      'https://worklenz.test/?next=x',
      'https://',
    ]) {
      await assert.rejects(connect({ api_key: 'k', server_url }), /must look like https/);
    }
  });

  it('does not follow a redirect', async () => {
    mockApi().get('/v1/me').reply(302, '', { location: 'https://elsewhere.test/' });
    await assert.rejects(connect({ api_key: 'wlz_pat_test', server_url: SERVER }), /not a Worklenz/);
  });

  it('explains an address that answers with a web page', async () => {
    mockApi().get('/v1/me').reply(200, '<!doctype html>', { 'content-type': 'text/html' });
    await assert.rejects(connect({ api_key: 'wlz_pat_test', server_url: SERVER }), /not a Worklenz/);
  });

  it('asks the user to reconnect when the key is refused', async () => {
    mockApi().get('/v1/me').reply(401, { error: { code: 'unauthorized', message: 'Bad key' } });
    await assert.rejects(connect({ api_key: 'wlz_pat_test', server_url: SERVER }), error => {
      assert.equal(error.name, 'ExpiredAuthError');
      return true;
    });
  });

  it('waits as long as the API asks when a limit is reached', async () => {
    mockApi()
      .get('/v1/me')
      .reply(429, { error: { code: 'rate_limited', message: 'Slow down' } }, { 'retry-after': '42' });
    await assert.rejects(connect({ api_key: 'wlz_pat_test', server_url: SERVER }), error => {
      assert.equal(error.name, 'ThrottledError');
      assert.equal(JSON.parse(error.message).delay, 42);
      return true;
    });
  });

  it('shows the message the API sends', async () => {
    mockApi()
      .get('/v1/me')
      .reply(403, { error: { code: 'plan_required', message: 'Your plan has no API access.' } });
    await assert.rejects(
      connect({ api_key: 'wlz_pat_test', server_url: SERVER }),
      /Your plan has no API access/
    );
  });
});

describe('triggers', () => {
  it('sends the project and a start time, and leaves empty fields out', async () => {
    mockApi()
      .get('/v1/tasks')
      .query(q => q.project_id === PROJECT && q.limit === '100' && Date.parse(q.created_since) > 0 && !('cursor' in q))
      .reply(200, page([task()]));
    assert.equal((await trigger('new_task', makeBundle({ project_id: PROJECT }))).length, 1);

    mockApi()
      .get('/v1/time-logs')
      .query(q => q.limit === '100' && Date.parse(q.created_since) > 0 && !('project_id' in q))
      .reply(200, page([resources.timeLog.sample]));
    assert.equal((await trigger('new_time_log', makeBundle({ project_id: '' }))).length, 1);
  });

  it('reads one page when polling, and more when a Zap is turned on', async () => {
    mockApi().get('/v1/projects').query({ limit: '100' }).reply(200, page([{ id: 'a' }], 'next'));
    assert.equal((await trigger('new_project', makeBundle())).length, 1);

    mockApi().get('/v1/projects').query({ limit: '100' }).reply(200, page([{ id: 'a' }], 'next'));
    mockApi()
      .get('/v1/projects')
      .query({ limit: '100', cursor: 'next' })
      .reply(200, page([{ id: 'b' }]));
    const items = await trigger('new_project', makeBundle({}, { meta: { isPopulatingDedupe: true } }));
    assert.deepEqual(items.map(item => item.id), ['a', 'b']);
  });

  it('treats each change and each completion of a task as new', async () => {
    const primary = key =>
      App.triggers[key].operation.outputFields.filter(f => f.primary).map(f => f.key);
    assert.deepEqual(primary('new_task'), ['id']);
    assert.deepEqual(primary('task_updated'), ['id', 'updated_at']);
    assert.deepEqual(primary('task_completed'), ['id', 'completed_at']);

    const created_at = '2026-12-30T00:00:00.000Z';
    mockApi()
      .get('/v1/tasks')
      .query(q => Boolean(q.updated_since))
      .reply(200, page([task({ id: 'changed' }), task({ id: 'new', created_at, updated_at: created_at })]));
    const updated = await trigger('task_updated', makeBundle());
    assert.deepEqual(updated.map(item => item.id), ['changed']);
  });
});

describe('dropdowns', () => {
  it('shows the task key and falls back to the email of a member without a name', async () => {
    mockApi().get('/v1/tasks').query(true).reply(200, page([task()]));
    assert.equal((await dropdown('task_list'))[0].name, 'WEB-12 Write the launch email');

    mockApi()
      .get('/v1/members')
      .query({ project_id: PROJECT, limit: '100' })
      .reply(200, page([{ id: 'm', name: null, email: 'new@example.com' }]));
    const members = await dropdown('member_list', { project_id: PROJECT });
    assert.equal(members[0].name, 'new@example.com');
  });

  it('loads the next page and stops after the last one', async () => {
    mockApi().get('/v1/projects').query({ limit: '100' }).reply(200, page([{ id: 'a' }], 'next'));
    mockApi()
      .get('/v1/projects')
      .query({ limit: '100', cursor: 'next' })
      .reply(200, page([{ id: 'b' }]));
    const pages = [];
    for (const number of [0, 1, 2]) pages.push(await dropdown('project_list', {}, number));
    assert.deepEqual(pages, [[{ id: 'a' }], [{ id: 'b' }], []]);
  });

  it('needs a project to list statuses', async () => {
    await assert.rejects(dropdown('status_list'), /Choose a project first/);
    mockApi().get(`/v1/projects/${PROJECT}/statuses`).reply(200, { data: [{ id: 's', name: 'To Do' }] });
    assert.equal((await dropdown('status_list', { project_id: PROJECT }))[0].name, 'To Do');
  });
});

describe('actions', () => {
  it('creates a task with the day the user picked, whatever their time zone', async () => {
    mockApi()
      .post('/v1/tasks', {
        project_id: PROJECT,
        name: 'Call Acme',
        assignee_ids: ['m1', 'm2'],
        end_date: '2026-12-31',
      })
      .reply(201, task());
    const result = await create('create_task', {
      project_id: PROJECT,
      name: 'Call Acme',
      description: '',
      status_id: null,
      assignee_ids: ['m1', 'm2'],
      end_date: '2026-12-31T00:00:00+05:30',
    });
    assert.equal(result.key, 'WEB-12');
  });

  it('updates only the fields that were filled in', async () => {
    mockApi().patch(`/v1/tasks/${TASK}`, { status_id: 'done' }).reply(200, task());
    await create('update_task', {
      project_id: PROJECT,
      task_id: TASK,
      name: '',
      assignee_ids: [],
      status_id: 'done',
    });
  });

  it('creates a project from a template', async () => {
    mockApi()
      .post('/v1/projects', { name: 'Acme site', template_id: 't', start_date: '2027-01-04' })
      .reply(201, resources.project.sample);
    await create('create_project', { name: 'Acme site', template_id: 't', start_date: '2027-01-04' });
  });

  it('adds a comment, and cannot be sent to another path through the task ID', async () => {
    mockApi()
      .post('/v1/tasks/..%2Fprojects/comments', { content: 'Hi' })
      .reply(400, { error: { code: 'invalid_request', message: 'id: Invalid UUID' } });
    await assert.rejects(create('add_comment', { task_id: '../projects', content: 'Hi' }), /Invalid UUID/);
  });

  it('turns minutes into seconds and refuses anything that is not a duration', async () => {
    mockApi()
      .post(`/v1/tasks/${TASK}/time-logs`, { seconds: 5430, logged_at: '2026-12-31T03:30:00.000Z' })
      .reply(201, resources.timeLog.sample);
    await create('log_time', {
      task_id: TASK,
      minutes: '90.5',
      logged_at: '2026-12-31T09:00:00+05:30',
    });
    for (const minutes of [0, -5, 'abc']) {
      await assert.rejects(create('log_time', { task_id: TASK, minutes }), /more than 0/);
    }
    await assert.rejects(
      create('log_time', { task_id: TASK, minutes: 5, logged_at: 'soon' }),
      /not a date/
    );
  });
});

describe('searches', () => {
  const clients = [{ id: '1', name: 'Acme Holdings' }, { id: '2', name: 'ACME' }];

  it('returns only whole matches unless partial ones are allowed', async () => {
    const mock = () =>
      mockApi().get('/v1/clients').query({ search: 'Acme', limit: '100' }).reply(200, page(clients));
    mock();
    assert.deepEqual((await search('find_client', { query: ' Acme ' })).map(c => c.id), ['2']);
    mock();
    const all = await search('find_client', { query: 'Acme', allow_partial: true });
    assert.deepEqual(all.map(c => c.id), ['2', '1']);
  });

  it('keeps reading until it reaches the exact task key', async () => {
    mockApi()
      .get('/v1/tasks')
      .query({ search: 'WEB-1', limit: '100' })
      .reply(200, page([task({ id: 'x', key: 'WEB-10' })], 'next'));
    mockApi()
      .get('/v1/tasks')
      .query({ search: 'WEB-1', limit: '100', cursor: 'next' })
      .reply(200, page([task({ id: 'y', key: 'WEB-1' })], 'more'));
    assert.deepEqual((await search('find_task', { query: 'web-1'.toUpperCase() })).map(t => t.id), ['y']);
  });

  it('finds a member by email and returns nothing for an empty search', async () => {
    mockApi().get('/v1/members').query(true).reply(200, page([resources.member.sample]));
    assert.equal((await search('find_member', { query: 'SAM@example.com' })).length, 1);
    assert.deepEqual(await search('find_member', { query: ' ' }), []);
  });
});
