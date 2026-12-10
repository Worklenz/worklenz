jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../shared/project-role-permissions', () => ({
  getVisibleProjectIds: jest.fn().mockResolvedValue(['visible-project']),
  getProjectRolePermissionFlags: jest.fn(),
}));

import db from '../config/db';
import ProjectsListController from '../controllers/projects/projects-list-controller';
import { createMockRequest, createMockResponse } from '../tests/utils/express-mock';

const query = db.query as jest.Mock;
const member = { id: 'user-1', team_id: 'team-1', team_member_id: 'tm-1' };
const admin = { ...member, is_admin: true };

/** Every $n placeholder has a bound value and every bound value is used. */
const expectPlaceholdersBound = (sql: string, params: unknown[]) => {
  const used = new Set([...sql.matchAll(/\$(\d+)/g)].map(m => Number(m[1])));
  expect([...used].sort((a, b) => a - b)).toEqual(params.map((_, i) => i + 1));
};

const projectRow = (extra: Record<string, unknown> = {}) => ({
  id: 'p1',
  all_tasks_count: 4,
  completed_tasks_count: 1,
  updated_at: new Date().toISOString(),
  names: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }, { name: 'E' }],
  project_manager_team_member_id: 'tm-9',
  ...extra,
});

beforeEach(() => query.mockReset());

describe('ProjectsListController.getMyProjectsToTasks', () => {
  it('binds team, user and visible project ids', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: 'p1' }] });
    const res = createMockResponse();
    await ProjectsListController.getMyProjectsToTasks(createMockRequest({ user: member }), res);

    const [sql, params] = query.mock.calls[0];
    expect(params).toEqual(['team-1', 'user-1', ['visible-project']]);
    expectPlaceholdersBound(sql, params);
    expect(sql).toContain('ap.user_id = $2');
    expect(res.body.body).toEqual([{ id: 'p1' }]);
  });
});

describe('ProjectsListController.get', () => {
  it('decorates rows with progress, tag list and project manager', async () => {
    query.mockResolvedValueOnce({ rows: [{ projects: { total: 1, data: [projectRow()] } }] });
    const res = createMockResponse();
    await ProjectsListController.get(createMockRequest({ user: member, query: {} }), res);

    const [row] = res.body.body.data;
    expect(row.progress).toBe('25');
    expect(row.updated_at_string).toEqual(expect.any(String));
    expect(row.names).toHaveLength(5); // 4 names + "+1" overflow tag
    expect(row.names[4]).toMatchObject({ name: '+1', end: true });
    expect(row.names.every((n: any) => typeof n.color_code === 'string')).toBe(true);
    expect(row.project_manager).toEqual({ id: 'tm-9' });
  });

  it('puts empty client/category values last when sorting by them', async () => {
    query.mockResolvedValue({ rows: [{ projects: { total: 0, data: [] } }] });
    await ProjectsListController.get(createMockRequest({ user: member, query: { field: 'CLIENT', order: 'desc' } }), createMockResponse());
    expect(query.mock.calls[0][0]).toMatch(/ORDER BY \(\(SELECT name FROM clients WHERE id = projects\.client_id\) IS NOT NULL\) DESC, .* DESC NULLS LAST/s);

    query.mockClear();
    await ProjectsListController.get(createMockRequest({ user: member, query: { field: 'end_date' } }), createMockResponse());
    expect(query.mock.calls[0][0]).toContain('ORDER BY end_date ASC NULLS LAST');
  });

  it('binds every filter value and keeps placeholders contiguous', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const res = createMockResponse();
    await ProjectsListController.get(createMockRequest({
      user: member,
      query: {
        categories: 'none c1', statuses: 's1', priorities: 'pr1', clients: 'cl1',
        project_types: 'software', search: 'apollo', filter: '1',
      },
    }), res);

    const [sql, params] = query.mock.calls[0];
    expectPlaceholdersBound(sql, params);
    expect(params.slice(0, 8)).toEqual(['team-1', 'user-1', 'tm-1', 'c1', 's1', 'pr1', 'cl1', 'software']);
    expect(sql).toContain('category_id IS NULL OR category_id IN ($4)');
    expect(sql).toContain('is_member_of_project(projects.id, $2, $1)');
    expect(sql).toContain('favorite_projects WHERE user_id = $2');
    expect(res.body.body).toEqual({ total: 0, data: [] });
  });

  it('does not add the membership check for admins', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await ProjectsListController.get(createMockRequest({ user: admin, query: {} }), createMockResponse());
    expect(query.mock.calls[0][0]).not.toContain('is_member_of_project');
  });
});

describe('ProjectsListController.getGrouped', () => {
  const run = async (user: Record<string, unknown>, q: Record<string, unknown>) => {
    query.mockResolvedValueOnce({ rows: [{ groups: { total_groups: 1, total_projects: 1, data: [
      { group_key: 'g1', projects: [projectRow()] },
    ] } }] });
    const res = createMockResponse();
    await ProjectsListController.getGrouped(createMockRequest({ user, query: q }), res);
    return { sql: query.mock.calls[0][0] as string, params: query.mock.calls[0][1] as unknown[], res };
  };

  it.each([
    ['client', 'LEFT JOIN clients ON projects.client_id = clients.id'],
    ['status', 'LEFT JOIN sys_project_statuses ON projects.status_id'],
    ['priority', 'LEFT JOIN sys_project_priorities ON projects.priority_id'],
    ['category', 'LEFT JOIN project_categories ON projects.category_id'],
    ["x'; DROP TABLE projects; --", 'LEFT JOIN project_categories ON projects.category_id'],
  ])('groups by %s using a fixed join', async (groupBy, join) => {
    const { sql } = await run(member, { groupBy });
    expect(sql).toContain(join);
    expect(sql).not.toContain('DROP TABLE');
  });

  it('binds search and filters in order and keeps placeholders contiguous', async () => {
    const { sql, params } = await run(member, {
      search: 'apollo', categories: 'c1', statuses: 's1', priorities: 'none', clients: 'none cl1', project_types: 'general',
    });
    expectPlaceholdersBound(sql, params);
    expect(params[0]).toBe('team-1');
    // ...search patterns, categories, statuses, (priority "none" binds nothing), clients, types, user, size, offset, ids
    expect(params.slice(-8, -3)).toEqual(['c1', 's1', 'cl1', 'general', 'user-1']);
    const ci = params.indexOf('cl1') + 1;
    expect(sql).toContain(`(projects.client_id IS NULL OR projects.client_id IN ($${ci}))`);
    expect(sql).toContain(`(p2.client_id IS NULL OR p2.client_id IN ($${ci}))`);
    expect(sql).toContain('AND priority_id IS NULL');
    expect(params.at(-1)).toEqual(['visible-project']);
  });

  it('maps the sort field onto the inner p2 alias and ignores unknown fields', async () => {
    const { sql } = await run(member, { field: 'projects.end_date', order: 'desc' });
    expect(sql).toContain('ORDER BY p2.end_date DESC');
    query.mockReset();
    const unknown = await run(member, { field: 'users.password' });
    expect(unknown.sql).not.toContain('users.password');
    expect(unknown.sql).toContain('ORDER BY p2.name ASC');
  });

  it('only applies the membership check to non-admins', async () => {
    expect((await run(member, {})).sql).toContain('is_member_of_project(projects.id');
    query.mockReset();
    expect((await run(admin, {})).sql).not.toContain('is_member_of_project');
  });

  it('decorates projects inside each group', async () => {
    const { res } = await run(member, {});
    const [project] = res.body.body.data[0].projects;
    expect(project.progress).toBe('25');
    expect(project.project_manager).toEqual({ id: 'tm-9' });
    expect(project.names[4]).toMatchObject({ name: '+1', end: true });
  });

  it('returns an empty grouped shape when there is no result row', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const res = createMockResponse();
    await ProjectsListController.getGrouped(createMockRequest({ user: member, query: {} }), res);
    expect(res.body.body).toEqual({ total_groups: 0, total_projects: 0, data: [] });
  });
});
