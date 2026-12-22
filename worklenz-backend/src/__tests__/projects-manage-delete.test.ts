jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../services/activity-logging.service', () => ({
  ActivityLoggingService: { logProjectDeleted: jest.fn() },
}));
jest.mock('../services/audit-log.service', () => ({
  actorFromSessionUser: jest.fn(() => ({ id: 'actor' })),
  logAuditEvent: jest.fn(),
}));

import db from '../config/db';
import ProjectsManageController from '../controllers/projects/projects-manage-controller';
import { ActivityLoggingService } from '../services/activity-logging.service';
import { logAuditEvent } from '../services/audit-log.service';
import { createMockRequest, createMockResponse } from '../tests/utils/express-mock';

const query = db.query as jest.Mock;
const logDeleted = ActivityLoggingService.logProjectDeleted as jest.Mock;
const audit = logAuditEvent as jest.Mock;

const run = async (user: Record<string, unknown>) => {
  const res = createMockResponse();
  await ProjectsManageController.deleteById(createMockRequest({ user, params: { id: 'project-1' } }), res);
  return res;
};

beforeEach(() => {
  query.mockReset();
  logDeleted.mockReset();
  audit.mockReset();
});

describe('ProjectsManageController.deleteById', () => {
  it('returns 404 and deletes nothing for a project outside the caller team', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const res = await run({ id: 'user-1', team_id: 'team-1' });

    expect(res.statusCode).toBe(404);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toEqual(['project-1', 'team-1']);
    expect(logDeleted).not.toHaveBeenCalled();
  });

  it('logs, deletes tasks then the team-scoped project, and reports what was deleted', async () => {
    query.mockResolvedValueOnce({ rows: [{ name: 'Apollo', color_code: '#123' }] }).mockResolvedValue({ rows: [] });
    const res = await run({ id: 'user-1', team_id: 'team-1', organization_id: 'org-1' });

    expect(logDeleted).toHaveBeenCalledWith('team-1', 'project-1', 'user-1', 'Apollo');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-1', teamId: 'team-1', description: 'Deleted project "Apollo"',
    }));
    expect(query.mock.calls[1]).toEqual(['DELETE FROM tasks WHERE project_id = $1', ['project-1']]);
    expect(query.mock.calls[2]).toEqual(['DELETE FROM projects WHERE id = $1 AND team_id = $2', ['project-1', 'team-1']]);
    expect(res.statusCode).toBe(200);
    expect(res.body.body).toEqual({
      message: 'Project "Apollo" has been successfully deleted',
      deleted_project: { name: 'Apollo', color_code: '#123' },
    });
  });

  it('skips the audit event when the session has no organization', async () => {
    query.mockResolvedValueOnce({ rows: [{ name: 'Apollo', color_code: '#123' }] }).mockResolvedValue({ rows: [] });
    await run({ id: 'user-1', team_id: 'team-1' });
    expect(audit).not.toHaveBeenCalled();
  });
});
