jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn() } }));

import db from '../config/db';
import {
  buildCategoryFilter,
  buildClientFilter,
  buildPriorityFilter,
  buildProjectTypeFilter,
  buildStatusFilter,
  isNullableLookupSort,
  mapMemberSortField,
  mapProjectSortField,
  toSqlSortOrder,
} from '../controllers/projects/projects-sql-filters';
import ProjectsMaintenanceController from '../controllers/projects/projects-maintenance-controller';
import { createMockRequest, createMockResponse } from '../tests/utils/express-mock';

describe('project SQL filter builders', () => {
  it('returns nothing for empty input', () => {
    expect(buildCategoryFilter('', 3)).toEqual({ clause: '', params: [] });
    expect(buildStatusFilter('   ', 3)).toEqual({ clause: '', params: [] });
    expect(buildPriorityFilter(undefined as unknown as string, 3)).toEqual({ clause: '', params: [] });
  });

  it('binds ids as parameters from the given offset', () => {
    const injected = "a') OR 1=1 --";
    expect(buildCategoryFilter(`c1 ${injected}`, 4)).toEqual({
      clause: 'AND category_id IN ($4, $5, $6, $7, $8)',
      params: ['c1', "a')", 'OR', '1=1', '--'],
    });
    expect(buildStatusFilter('s1 s2', 2)).toEqual({ clause: 'AND status_id IN ($2, $3)', params: ['s1', 's2'] });
  });

  it('handles the "none" sentinel', () => {
    expect(buildPriorityFilter('none', 2)).toEqual({ clause: 'AND priority_id IS NULL', params: [] });
    expect(buildPriorityFilter('none p1', 2)).toEqual({
      clause: 'AND (priority_id IS NULL OR priority_id IN ($2))',
      params: ['p1'],
    });
  });

  it('builds matching outer and inner client clauses', () => {
    const filter = buildClientFilter('none c1', 5);
    expect(filter.clause).toBe('AND (projects.client_id IS NULL OR projects.client_id IN ($5))');
    expect(filter.innerClause).toBe('AND (p2.client_id IS NULL OR p2.client_id IN ($5))');
    expect(filter.params).toEqual(['c1']);
  });

  it('only accepts known project types', () => {
    expect(buildProjectTypeFilter("software x'--", 2)).toEqual({
      clause: "AND COALESCE(project_type, 'general') IN ($2)",
      params: ['software'],
    });
    expect(buildProjectTypeFilter('bogus', 2)).toEqual({ clause: '', params: [] });
  });
});

describe('project sort mapping', () => {
  it('maps whitelisted keys and rejects everything else', () => {
    expect(mapProjectSortField('PRIORITY')).toContain('sys_project_priorities');
    expect(mapProjectSortField('projects.end_date')).toBe('projects.end_date');
    expect(mapProjectSortField('users.password')).toBe('name');
    expect(mapProjectSortField('projects.pg_sleep')).toBe('name');
    expect(mapProjectSortField('constructor')).toBe('name');
    expect(mapProjectSortField('__proto__', 'projects.name')).toBe('projects.name');
  });

  it('flags nullable lookup sorts', () => {
    expect(isNullableLookupSort(mapProjectSortField('CLIENT'))).toBe(true);
    expect(isNullableLookupSort(mapProjectSortField('category'))).toBe(true);
    expect(isNullableLookupSort(mapProjectSortField('name'))).toBe(false);
  });

  it('maps member sort keys', () => {
    expect(mapMemberSortField('access')).toBe('role_level');
    expect(mapMemberSortField('toString')).toBe('name');
  });

  it('normalises sort order', () => {
    expect(toSqlSortOrder('descend')).toBe('DESC');
    expect(toSqlSortOrder('desc; DROP TABLE x')).toBe('ASC');
  });
});

describe('ProjectsMaintenanceController', () => {
  const query = db.query as jest.Mock;
  beforeEach(() => query.mockReset());

  it.each(['updateExistPhaseColors', 'updateExistSortOrder'] as const)('%s responds when done', async (method) => {
    query.mockResolvedValueOnce({ rows: [{ id: 'ph1', name: 'Plan', project_id: 'p1' }] }).mockResolvedValueOnce({ rows: [] });
    const res = createMockResponse();
    await ProjectsMaintenanceController[method](createMockRequest({}), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(query).toHaveBeenCalledTimes(2);
  });
});
