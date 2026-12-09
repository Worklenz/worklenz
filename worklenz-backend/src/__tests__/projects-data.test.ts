jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn() } }));

import db from '../config/db';
import { getProjectManager, setProjectPriority } from '../controllers/projects/projects-data';

const query = db.query as jest.Mock;

beforeEach(() => query.mockReset());

describe('projects-data', () => {
  it('getProjectManager returns PROJECT_MANAGER rows for the project', async () => {
    query.mockResolvedValueOnce({ rows: [{ team_member_id: 'tm-1' }] });
    await expect(getProjectManager('project-1')).resolves.toEqual([{ team_member_id: 'tm-1' }]);
    expect(query.mock.calls[0][0]).toContain("key = 'PROJECT_MANAGER'");
    expect(query.mock.calls[0][1]).toEqual(['project-1']);
  });

  it('getProjectManager returns [] when the driver gives no rows', async () => {
    query.mockResolvedValueOnce({});
    await expect(getProjectManager('project-1')).resolves.toEqual([]);
  });

  it('setProjectPriority only updates the project inside the given team', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await setProjectPriority('project-1', null, 'team-1');
    expect(query.mock.calls[0][0]).toMatch(/WHERE id = \$1\s+AND team_id = \$3/);
    expect(query.mock.calls[0][1]).toEqual(['project-1', null, 'team-1']);
  });
});
