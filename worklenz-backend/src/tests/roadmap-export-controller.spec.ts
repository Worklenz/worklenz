jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../services/roadmap/roadmap-export-runner', () => ({
  RoadmapExportBusyError: class RoadmapExportBusyError extends Error {},
  runRoadmapExport: jest.fn(),
}));
import { EventEmitter } from 'events';
import db from '../config/db';
import GanttController from '../controllers/gantt-controller';
import { RoadmapExportBusyError, runRoadmapExport } from '../services/roadmap/roadmap-export-runner';
import { createMockRequest, createMockResponse } from './utils/express-mock';

const runner = runRoadmapExport as jest.Mock;
const query = db.query as jest.Mock;
const request = () => createMockRequest({ body: { project_id: 'project-id', format: 'pdf', group_by: 'phase', rows: [] } });
const response = () => Object.assign(new EventEmitter(), createMockResponse());

describe('roadmap export controller', () => {
  beforeEach(() => { runner.mockReset(); query.mockReset().mockResolvedValue({ rows: [{ name: 'Project' }] }); });

  it('returns a retryable response when workers are busy', async () => {
    runner.mockRejectedValue(new RoadmapExportBusyError());
    const res = response();
    await GanttController.exportRoadmap(request(), res);
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '5');
  });

  it('returns the worker-generated file with its original content type', async () => {
    runner.mockResolvedValue(Buffer.from('%PDF-'));
    const res = response();
    await GanttController.exportRoadmap(request(), res);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/pdf');
    expect(res.end).toHaveBeenCalledWith(Buffer.from('%PDF-'));
    expect(runner).toHaveBeenCalledWith('user-123', 'project-id', expect.objectContaining({ projectName: 'Project' }), expect.any(AbortSignal));
  });

  it('updates only the requested group date endpoint using the shared calendar-date contract', async () => {
    query.mockResolvedValue({ rows: [{
      group_type: 'priority',
      group_id: '2',
      start_date: '0099-12-31',
      end_date: '0100-01-01',
    }] });
    const res = createMockResponse();

    await GanttController.updateRoadmapGroupDates(createMockRequest({
      method: 'PUT',
      body: {
        project_id: 'project-id',
        group_type: 'priority',
        group_id: '2',
        start_date: '0099-12-31',
      },
    }), res);

    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('CASE WHEN $7 THEN EXCLUDED.end_date ELSE project_roadmap_group_dates.end_date END');
    expect(params).toEqual(['project-id', 'priority', '2', '0099-12-31', null, true, false]);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('rejects group dates outside the export calendar-date format', async () => {
    const res = createMockResponse();

    await GanttController.updateRoadmapGroupDates(createMockRequest({
      method: 'PUT',
      body: {
        project_id: 'project-id',
        group_type: 'priority',
        group_id: '2',
        end_date: '2026-03-01T00:00:00.000Z',
      },
    }), res);

    expect(query).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('keeps alias-only status date rows writable', async () => {
    query.mockResolvedValue({ rows: [{
      group_type: 'status',
      group_id: 'In Progress',
      start_date: null,
      end_date: '2026-03-10',
    }] });
    const res = createMockResponse();

    await GanttController.updateRoadmapGroupDates(createMockRequest({
      method: 'PUT',
      body: {
        project_id: 'project-id',
        group_type: 'status',
        group_id: 'In Progress',
        start_date: '2026-03-01',
      },
    }), res);

    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toContain('LOWER(name) = LOWER($1)');
    expect(query.mock.calls[1][1]).toEqual(['project-id', 'status', 'In Progress', '2026-03-01', null, true, false]);
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
