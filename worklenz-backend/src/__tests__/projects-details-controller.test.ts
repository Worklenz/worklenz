jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../shared/project-access', () => ({ getProjectAccessForRequest: jest.fn() }));
jest.mock('../shared/project-role-permissions', () => ({
  getProjectRolePermissionFlags: jest.fn(),
  getVisibleProjectIds: jest.fn(),
}));
jest.mock('../shared/status-category-order', () => ({ resolveProjectCategoryOrder: jest.fn() }));

import db from '../config/db';
import ProjectsDetailsController from '../controllers/projects/projects-details-controller';
import { getProjectAccessForRequest } from '../shared/project-access';
import { getProjectRolePermissionFlags } from '../shared/project-role-permissions';
import { resolveProjectCategoryOrder } from '../shared/status-category-order';
import { createMockRequest, createMockResponse } from '../tests/utils/express-mock';

const query = db.query as jest.Mock;
const getAccess = getProjectAccessForRequest as jest.Mock;
const getRoleFlags = getProjectRolePermissionFlags as jest.Mock;
const resolveOrder = resolveProjectCategoryOrder as jest.Mock;

const user = { id: 'user-1', team_id: 'team-1', team_member_id: 'tm-1' };
const req = (extra: Record<string, unknown> = {}) =>
  createMockRequest({ user, params: { id: 'project-1' }, ...extra });

const access = (finance: boolean) => ({
  permissions: { finance },
  isProjectManager: true,
  financeAccess: finance,
  canCreateProjectsFromTemplates: true,
});

beforeEach(() => {
  query.mockReset();
  getAccess.mockReset();
  getRoleFlags.mockReset().mockResolvedValue({ create_tasks: true });
  resolveOrder.mockReset().mockResolvedValue(['todo', 'doing', 'done']);
});

describe('ProjectsDetailsController.getById', () => {
  const projectRow = () => ({
    id: 'project-1',
    name: 'Apollo',
    budget: 5000,
    start_date: new Date('2026-03-01T10:00:00'),
    end_date: null,
    project_manager: {
      id: 'tm-9',
      project_manager_info: { name: 'Pat', email: 'pat@example.com', avatar_url: 'a.png' },
    },
  });

  it('scopes the lookup to the caller team and enriches the row', async () => {
    query
      .mockResolvedValueOnce({ rows: [projectRow()] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] }); // is_guest lookup
    getAccess.mockResolvedValue(access(true));
    const res = createMockResponse();

    await ProjectsDetailsController.getById(req(), res);

    expect(query.mock.calls[0][1]).toEqual(['project-1', 'team-1', 'user-1']);
    expect(query.mock.calls[0][0]).toContain('AND team_id = $2');
    const body = res.body.body;
    expect(body.start_date).toBe('2026-03-01');
    expect(body.project_manager).toMatchObject({ id: 'tm-9', name: 'Pat', email: 'pat@example.com', avatar_url: 'a.png' });
    expect(body.project_manager.color_code).toEqual(expect.any(String));
    expect(body.is_guest).toBe(true);
    expect(body.is_project_manager).toBe(true);
    expect(body.task_role_permissions).toEqual({ create_tasks: true });
    expect(body.budget).toBe(5000);
    expect(body.status_category_order).toEqual(['todo', 'doing', 'done']);
  });

  it('strips finance fields when the caller has no finance access', async () => {
    query.mockResolvedValueOnce({ rows: [projectRow()] }).mockResolvedValueOnce({ rowCount: 0, rows: [] });
    getAccess.mockResolvedValue(access(false));
    const res = createMockResponse();

    await ProjectsDetailsController.getById(req(), res);

    expect(res.body.body.budget).toBeNull();
    expect(res.body.body.is_guest).toBe(false);
  });

  it('falls back to no permissions and strips finance when access resolution fails', async () => {
    query.mockResolvedValueOnce({ rows: [projectRow()] }).mockRejectedValueOnce(new Error('guest lookup failed'));
    getAccess.mockRejectedValue(new Error('boom'));
    const res = createMockResponse();

    await ProjectsDetailsController.getById(req(), res);

    const body = res.body.body;
    expect(res.statusCode).toBe(200);
    expect(body.permissions).toBeNull();
    expect(body.is_project_manager).toBe(false);
    expect(body.finance_access).toBe(false);
    expect(body.budget).toBeNull();
    expect(body.is_guest).toBe(false);
  });

  it('returns null project_manager when none is assigned and null body when not found', async () => {
    query.mockResolvedValueOnce({ rows: [{ ...projectRow(), project_manager: null }] }).mockResolvedValueOnce({ rowCount: 0 });
    getAccess.mockResolvedValue(access(true));
    const res = createMockResponse();
    await ProjectsDetailsController.getById(req(), res);
    expect(res.body.body.project_manager).toBeNull();

    query.mockReset().mockResolvedValueOnce({ rows: [] });
    const missing = createMockResponse();
    await ProjectsDetailsController.getById(req(), missing);
    expect(missing.body.body).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectsDetailsController.getMembersByProjectId', () => {
  const run = async (q: Record<string, unknown>) => {
    query.mockResolvedValueOnce({
      rows: [{ total: 2, data: [
        { name: 'A', all_tasks_count: 4, completed_tasks_count: 1 },
        { name: 'B', all_tasks_count: 0, completed_tasks_count: 0 },
      ] }],
    });
    const res = createMockResponse();
    await ProjectsDetailsController.getMembersByProjectId(req({ query: q }), res);
    return { sql: query.mock.calls[0][0] as string, params: query.mock.calls[0][1] as unknown[], res };
  };

  it('binds the search term instead of interpolating it', async () => {
    const search = "x' OR '1'='1";
    const { sql, params } = await run({ search });
    expect(sql).not.toContain(search);
    expect(sql).toContain("ILIKE '%' || $5 || '%'");
    expect(params).toEqual(['project-1', 'team-1', expect.any(Number), 0, search]);
  });

  it('filters by member type', async () => {
    expect((await run({ member_type: 'guest' })).sql).toMatch(/AND \(pal\.key = 'GUEST'/);
    query.mockReset();
    expect((await run({ member_type: 'team' })).sql).toMatch(/AND NOT \(pal\.key = 'GUEST'/);
    query.mockReset();
    expect((await run({ member_type: "team' --" })).sql).not.toMatch(/AND (NOT )?\(pal\.key/);
  });

  it('sorts only by whitelisted columns and adds a name tie-breaker for access', async () => {
    expect((await run({ field: 'access', order: 'desc' })).sql).toContain('ORDER BY role_level DESC, name ASC');
    query.mockReset();
    expect((await run({ field: 'tm.password_hash' })).sql).toContain('ORDER BY name ASC');
  });

  it('computes member progress', async () => {
    const { res } = await run({});
    expect(res.body.body.data.map((m: any) => m.progress)).toEqual(['25', 0]);
  });

  it('returns the empty paginated shape when there is no result row', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const res = createMockResponse();
    await ProjectsDetailsController.getMembersByProjectId(req(), res);
    expect(res.body.body).toEqual({ total: 0, data: [] });
  });
});

describe('ProjectsDetailsController overview', () => {
  it('getOverview is scoped to the caller team', async () => {
    query.mockResolvedValueOnce({ rows: [{ done_task_count: 3, pending_task_count: 2 }] });
    const res = createMockResponse();
    await ProjectsDetailsController.getOverview(req(), res);
    expect(query.mock.calls[0][1]).toEqual(['project-1', 'team-1']);
    expect(res.body.body).toEqual({ done_task_count: 3, pending_task_count: 2 });
  });

  it('getOverviewMembers computes progress and contribution', async () => {
    query.mockResolvedValueOnce({ rows: [
      { id: 'tm-1', task_count: 4, done_task_count: 3, project_task_count: 8 },
      { id: 'tm-2', task_count: 0, done_task_count: 0, project_task_count: 0 },
    ] });
    const res = createMockResponse();
    await ProjectsDetailsController.getOverviewMembers(req({ query: { archived: 'true' } }), res);

    expect(query.mock.calls[0][1]).toEqual(['project-1', true]);
    expect(res.body.body).toEqual([
      expect.objectContaining({ progress: '75', contribution: '50', tasks: [] }),
      expect.objectContaining({ progress: 0, contribution: 0, tasks: [] }),
    ]);
  });

  it('getOverviewMembers treats anything but "true" as not archived', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await ProjectsDetailsController.getOverviewMembers(req({ query: { archived: '1' } }), createMockResponse());
    expect(query.mock.calls[0][1]).toEqual(['project-1', false]);
  });
});
