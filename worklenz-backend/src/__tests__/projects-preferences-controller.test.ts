jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../services/activity-logging.service', () => ({
  ActivityLoggingService: { logProjectActivity: jest.fn() },
}));

import db from '../config/db';
import ProjectsPreferencesController from '../controllers/projects/projects-preferences-controller';
import { ActivityLoggingService } from '../services/activity-logging.service';
import { LOG_I18N_KEYS } from '../shared/constants';
import { createMockRequest, createMockResponse } from '../tests/utils/express-mock';

const query = db.query as jest.Mock;
const logActivity = ActivityLoggingService.logProjectActivity as jest.Mock;
const user = { id: 'user-1', team_id: 'team-1', team_member_id: 'tm-1' };

beforeEach(() => {
  query.mockReset();
  logActivity.mockReset();
});

describe('ProjectsPreferencesController.toggleFavorite', () => {
  const run = async () => {
    const res = createMockResponse();
    await ProjectsPreferencesController.toggleFavorite(createMockRequest({ user, params: { id: 'project-1' } }), res);
    return res;
  };

  it('returns 404 for a project outside the caller team', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const res = await run();
    expect(res.statusCode).toBe(404);
    expect(query.mock.calls[0][1]).toEqual(['user-1', 'project-1', 'team-1']);
    expect(query).toHaveBeenCalledTimes(1);
    expect(logActivity).not.toHaveBeenCalled();
  });

  it.each([
    [false, LOG_I18N_KEYS.PROJECT_FAVORITED],
    [true, LOG_I18N_KEYS.PROJECT_UNFAVORITED],
  ])('toggles and logs (was favourite: %s)', async (isFavorite, i18nKey) => {
    query
      .mockResolvedValueOnce({ rows: [{ name: 'Apollo', is_favorite: isFavorite }] })
      .mockResolvedValueOnce({ rows: [{ toggle_favorite_project: null }] });
    const res = await run();

    expect(res.statusCode).toBe(200);
    expect(query.mock.calls[1]).toEqual(['SELECT toggle_favorite_project($1, $2);', ['user-1', 'project-1']]);
    expect(logActivity).toHaveBeenCalledWith(expect.objectContaining({
      teamId: 'team-1', projectId: 'project-1', userId: 'user-1', i18nKey, projectName: 'Apollo',
    }));
  });
});

describe('ProjectsPreferencesController.updatePinnedView', () => {
  const run = async (body: Record<string, unknown>) => {
    query.mockResolvedValue({ rows: [] });
    const res = createMockResponse();
    await ProjectsPreferencesController.updatePinnedView(createMockRequest({ user, body }), res);
    return res;
  };

  it('does nothing when no valid field is provided', async () => {
    const res = await run({ project_id: 'project-1', task_list_group_by: 'name; DROP TABLE x' });
    expect(res.statusCode).toBe(200);
    expect(query).not.toHaveBeenCalled();
  });

  it('updates only the provided fields with bound parameters', async () => {
    await run({ project_id: 'project-1', default_view: 'BOARD', board_group_by: 'priority' });
    expect(query).toHaveBeenCalledWith(
      'UPDATE project_members SET default_view = $1, board_group_by = $2 WHERE project_id = $3 AND team_member_id = $4',
      ['BOARD', 'priority', 'project-1', 'tm-1'],
    );
  });

  it('binds an arbitrary default_view value rather than interpolating it', async () => {
    const view = "x'; DROP TABLE projects; --";
    await run({ project_id: 'project-1', default_view: view, task_list_group_by: 'phase' });
    const [sql, params] = query.mock.calls[0];
    expect(sql).not.toContain(view);
    expect(params).toEqual([view, 'phase', 'project-1', 'tm-1']);
  });
});
