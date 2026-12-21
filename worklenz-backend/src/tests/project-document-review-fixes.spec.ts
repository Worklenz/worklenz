jest.unmock('../controllers/project-documents-controller');
jest.unmock('../decorators/handle-exceptions');
jest.unmock('../controllers/worklenz-controller-base');
jest.unmock('../models/server-response');
jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn() } }));

import db from '../config/db';
import ProjectDocumentsController from '../controllers/project-documents-controller';
import { createMockRequest, createMockResponse } from './utils/express-mock';

const query = db.query as jest.Mock;
beforeEach(() => { query.mockReset().mockResolvedValue({ rows: [] }); });

it('searches with a one-character LIKE escape that PostgreSQL accepts', async () => {
  await ProjectDocumentsController.search(createMockRequest({ query: { project_id: 'project', q: '50%_off' } }), createMockResponse());
  const [sql, params] = query.mock.calls[0] as [string, string[]];
  expect(sql).toContain("ESCAPE '\\'");
  expect(sql).not.toContain("ESCAPE '\\\\'");
  expect(params[1]).toBe('%50\\%\\_off%');
});

describe('mention targets for newly added mentions', () => {
  const check = (mentions: Array<{ type: 'member' | 'task'; id: string }>, rows: Array<Array<Record<string, string>>>) => {
    const client = { query: jest.fn() };
    rows.forEach(result => client.query.mockResolvedValueOnce({ rows: result }));
    client.query.mockResolvedValue({ rows: [] });
    return (ProjectDocumentsController as any).assertMentionTargets(client, { teamId: 'team', projectId: 'project' }, mentions);
  };

  it('accepts targets that are on the project', async () => {
    const result = await check([{ type: 'task', id: 't1' }], [[{ id: 't1' }]]);
    expect(result).toEqual({ error: null, gone: new Set() });
  });

  it('rejects a task that exists in another project', async () => {
    const result = await check([{ type: 'task', id: 't1' }], [[], [{ id: 't1' }]]);
    expect(result.error).toBe('A mentioned task is not in this project or you cannot open it');
  });

  it('limits new task mentions to tasks the author can open', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [{ id: 't1' }] }) };
    const author = { id: 'author', team_id: 'team' };
    await (ProjectDocumentsController as any).assertMentionTargets(
      client, { teamId: 'team', projectId: 'project' }, [{ type: 'task', id: 't1' }], author
    );
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('restrict_tasks_to_assignee');
    expect(params).toEqual(['project', ['t1'], 'author']);
  });

  it('skips the assignee check for authors who see every task', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [{ id: 't1' }] }) };
    const admin = { id: 'admin', team_id: 'team', is_admin: true };
    await (ProjectDocumentsController as any).assertMentionTargets(
      client, { teamId: 'team', projectId: 'project' }, [{ type: 'task', id: 't1' }], admin
    );
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).not.toContain('restrict_tasks_to_assignee');
    expect(params).toEqual(['project', ['t1']]);
  });

  it('rejects a member who exists but is not on the project', async () => {
    const result = await check([{ type: 'member', id: 'u1' }], [[], [{ id: 'u1' }]]);
    expect(result.error).toBe('A mentioned member is not on this project');
  });

  it('drops deleted tasks and users instead of failing the save', async () => {
    const result = await check(
      [{ type: 'task', id: 't1' }, { type: 'member', id: 'u1' }],
      [[], [], [], []]
    );
    expect(result.error).toBeNull();
    expect([...result.gone].sort()).toEqual(['member:u1', 'task:t1']);
  });
});

it('rejects a reorder that lists the same page twice', async () => {
  const a = '11111111-1111-4111-8111-111111111111';
  const res = createMockResponse();
  await ProjectDocumentsController.reorder(
    createMockRequest({
      user: { id: 'user', team_id: 'team' },
      body: { project_id: 'project', items: [{ id: a, parent_id: null, position: 0 }, { id: a, parent_id: null, position: 1 }] },
    }),
    res
  );
  expect(res.status).toHaveBeenCalledWith(400);
  expect(query).not.toHaveBeenCalled();
});
