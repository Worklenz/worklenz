jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../shared/project-role-permissions', () => ({
  getVisibleProjectIds: jest.fn().mockResolvedValue(['visible-project']),
  getProjectRolePermissionFlags: jest.fn(),
}));

import db from '../config/db';
import ProjectsListController from '../controllers/projects/projects-list-controller';
import { createMockRequest, createMockResponse } from '../tests/utils/express-mock';

const query = db.query as jest.Mock;
const INJECTION = "x' OR '1'='1";
const member = (q: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => createMockRequest({
  query: q,
  user: { id: 'user-123', team_id: 'team-123', team_member_id: 'tm-123', role_name: 'Member', ...extra },
});

/** Every $n placeholder must have a bound value (no gaps, none out of range). */
const expectPlaceholdersBound = (sql: string, params: unknown[]) => {
  const used = new Set([...sql.matchAll(/\$(\d+)/g)].map(m => Number(m[1])));
  expect(Math.max(...used)).toBe(params.length);
  for (let i = 1; i <= params.length; i++) expect(used.has(i)).toBe(true);
};

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [{ projects: { total: 0, data: [] } }] });
});

describe('ProjectsController SQL parameterization', () => {
  it('getMyProjects binds the user id and starts search placeholders after team_id', async () => {
    await ProjectsListController.getMyProjects(member({ search: 'alpha' }, { id: INJECTION }), createMockResponse());
    const [sql, params] = query.mock.calls[0];
    expect(sql).not.toContain(INJECTION);
    expect(sql).not.toMatch(/name ILIKE \$1\b/);
    expect(params[0]).toBe('team-123');
    expect(params).toContain(INJECTION);
    expectPlaceholdersBound(sql, params);
  });

  it('get binds team_member_id instead of interpolating it', async () => {
    await ProjectsListController.get(member({}, { team_member_id: INJECTION }), createMockResponse());
    const [sql, params] = query.mock.calls[0];
    expect(sql).not.toContain(INJECTION);
    expect(params[2]).toBe(INJECTION);
    expectPlaceholdersBound(sql, params);
  });

  it('get ignores non-whitelisted sort fields', async () => {
    await ProjectsListController.get(member({ field: 'users.password' }), createMockResponse());
    expect(query.mock.calls[0][0]).not.toContain('users.password');
    query.mockClear();
    await ProjectsListController.get(member({ field: 'constructor' }), createMockResponse());
    expect(query.mock.calls[0][0]).toMatch(/ORDER BY name ASC/);
  });

  it.each([
    ['member, no filter', {}, {}],
    ['member, search + assigned to me', { search: 'a', filter: '2' }, {}],
    ['admin, assigned to me', { filter: '2' }, { is_admin: true }],
    ['admin, search', { search: 'a' }, { is_admin: true }],
  ])('getAllTasks numbers placeholders correctly (%s)', async (_label, q, extra) => {
    await ProjectsListController.getAllTasks(member(q, extra), createMockResponse());
    const [sql, params] = query.mock.calls[0];
    expectPlaceholdersBound(sql, params);
    const userIdx = params.indexOf('user-123') + 1;
    if (sql.includes('is_member_of_project')) {
      expect(sql).toContain(`is_member_of_project(p.id, $${userIdx}, $1)`);
    }
    const limitIdx = params.length - 2; // ..., size, offset, visibleProjectIds
    expect(sql).toContain(`LIMIT $${limitIdx} OFFSET $${limitIdx + 1}`);
  });
});
