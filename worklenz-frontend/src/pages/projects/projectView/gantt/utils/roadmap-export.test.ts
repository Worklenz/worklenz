import { describe, expect, it } from 'vitest';
import { GanttTask } from '../types/gantt-types';
import { buildRoadmapExportRows } from './roadmap-export';

const task = (overrides: Partial<GanttTask>): GanttTask => ({
  id: 'task-1',
  name: 'Design review',
  start_date: new Date(2026, 2, 2),
  end_date: new Date(2026, 2, 10),
  progress: 40,
  type: 'task',
  status: 'Doing',
  priority: 'High',
  assignees: [{ assignee_name: 'Ada Lovelace' }],
  dependencies: ['task-2'],
  ...overrides,
});

describe('buildRoadmapExportRows', () => {
  it('preserves separators in structured dependency names', () => {
    const rows = buildRoadmapExportRows([
      task({ id: 'task-1', dependencies: ['task-2'] }),
      task({ id: 'task-2', name: 'Build; verify, test', dependencies: [] }),
    ]);
    expect(rows[0].dependencyLinks).toEqual([
      { name: 'Build; verify, test', relation: 'depends on', relatedId: 'task-2' },
    ]);
    expect(rows.map(row => row.id)).toEqual(['task-1', 'task-2']);
  });
  it('writes each section, then its tasks and subtasks, in the order on screen', () => {
    const rows = buildRoadmapExportRows([
      {
        id: 'phase-1',
        name: 'Discovery',
        start_date: new Date(2026, 2, 1),
        end_date: new Date(2026, 2, 20),
        progress: 0,
        done_progress: 25,
        type: 'milestone',
        is_milestone: true,
        color: '#52c41a',
        children: [task({ id: 'task-1' })],
      },
      task({
        id: 'task-1',
        children: [
          {
            id: 'sub-1',
            name: 'Wireframes',
            start_date: new Date(2026, 2, 3),
            end_date: new Date(2026, 2, 4),
            progress: 100,
            type: 'task',
            status: 'Done',
            priority: 'Medium',
            assignees: [{ assignee_name: 'Grace Hopper' }],
          },
        ],
      }),
      task({ id: 'task-2', name: 'Kickoff', dependencies: [], progress: 100 }),
    ]);

    expect(rows.map(row => [row.kind, row.name])).toEqual([
      ['group', 'Discovery'],
      ['task', 'Design review'],
      ['subtask', 'Wireframes'],
      ['task', 'Kickoff'],
    ]);
    expect(rows[0].progress).toBe(25);
    expect(rows[0].color).toBe('#52c41a');
    expect(rows[0].startDate).toBe('2026-03-01');
    expect(rows[1].assignees).toBe('Ada Lovelace');
    expect(rows[1].dependencies).toBe('Kickoff');
    expect(rows[1].status).toBe('Doing');
    expect(rows[2].parent).toBe('Design review');
    expect(rows[2].assignees).toBe('Grace Hopper');
    expect(rows[2].priority).toBe('Medium');
  });

  it('includes dependency types and subtask dependencies when available', () => {
    const rows = buildRoadmapExportRows([
      task({
        id: 'task-1',
        name: 'Design review',
        dependencies: ['task-2'],
        dependencyRecords: [
          {
            id: 'dep-1',
            task_id: 'task-1',
            related_task_id: 'task-2',
            dependency_type: 'blocked_by',
          },
        ],
        children: [
          task({
            id: 'sub-1',
            name: 'Wireframes',
            dependencies: ['task-2'],
            dependencyRecords: [
              {
                id: 'dep-2',
                task_id: 'sub-1',
                related_task_id: 'task-2',
                dependency_type: 'finish_to_start',
              },
            ],
          }),
        ],
      }),
      task({ id: 'task-2', name: 'Kickoff', dependencies: [] }),
    ]);

    expect(rows[0].dependencies).toBe('Kickoff [blocked by]');
    expect(rows[1].kind).toBe('subtask');
    expect(rows[1].dependencies).toBe('Kickoff [finish to start]');
  });

  it('does not repeat a section’s children as extra tasks', () => {
    const child = task({ id: 'only-once', name: 'Once' });
    const rows = buildRoadmapExportRows([
      {
        id: 'phase-1',
        name: 'Build',
        start_date: null,
        end_date: null,
        progress: 0,
        type: 'milestone',
        is_milestone: true,
        children: [child],
      },
      child,
    ]);

    expect(rows.filter(row => row.name === 'Once')).toHaveLength(1);
  });

  describe('colour and tint', () => {
    const phase = (overrides: Partial<GanttTask> = {}): GanttTask => ({
      id: 'phase-1',
      name: 'Discovery',
      start_date: null,
      end_date: null,
      progress: 0,
      type: 'milestone',
      is_milestone: true,
      color: '#52c41a',
      phase_id: 'p1',
      ...overrides,
    });
    const colored = task({
      id: 'task-1',
      status_color: '#faad14',
      priority_color: '#ff4d4f',
      phase_color: '#722ed1',
      phase_id: 'p1',
      dependencies: [],
      children: [task({ id: 'sub-1', name: 'Sub', dependencies: [], status_color: '#13c2c2', priority_color: '#1677ff' })],
    });

    it('keeps colour null and adds no tint when no options are given (backward compatible)', () => {
      const rows = buildRoadmapExportRows([phase(), colored]);
      expect(rows.map(row => row.color)).toEqual(['#52c41a', null, null]);
      expect(rows.every(row => !row.tint)).toBe(true);
    });

    it.each([
      ['status', '#faad14', '#13c2c2'],
      ['priority', '#ff4d4f', '#1677ff'],
      ['phase', '#722ed1', '#722ed1'], // subtask inherits its parent's phase colour
      ['default', '#1890ff', '#1890ff'],
      ['none', '#ffffff', '#ffffff'],
    ] as const)('resolves the %s rule per task', (rule, taskColor, subtaskColor) => {
      const rows = buildRoadmapExportRows([phase(), colored], {
        groupBy: 'phase',
        colorRule: rule,
        projectColor: '#1890ff',
      });
      expect(rows[0].color).toBe('#52c41a'); // phase bars keep the phase colour
      expect(rows[1].color).toBe(taskColor);
      expect(rows[2].color).toBe(subtaskColor);
    });

    it('falls back to the neutral grey when the rule has no colour for a task', () => {
      const rows = buildRoadmapExportRows([phase(), task({ id: 't', dependencies: [] })], {
        groupBy: 'phase',
        colorRule: 'priority',
      });
      expect(rows[1].color).toBe('#8c8c8c');
    });

    const dated = { start_date: new Date(2026, 2, 2), end_date: new Date(2026, 2, 20) };

    it('gives only the phase row a band, under Phase grouping only', () => {
      const phased = buildRoadmapExportRows([phase(dated), colored], { groupBy: 'phase', colorRule: 'status' });
      // 30% of #52c41a over white; tasks and subtasks carry no tint.
      expect(phased.map(row => row.tint ?? null)).toEqual(['#cbedba', null, null]);

      for (const groupBy of ['status', 'priority'] as const) {
        const rows = buildRoadmapExportRows([phase(dated), colored], { groupBy, colorRule: 'status' });
        expect(rows.map(row => row.tint ?? null)).toEqual([null, null, null]);
      }
    });

    it('leaves a phase without a colour, or without dates, with no band', () => {
      const noColour = buildRoadmapExportRows([phase({ ...dated, color: undefined }), colored], { groupBy: 'phase', colorRule: 'status' });
      expect(noColour.map(row => row.tint ?? null)).toEqual([null, null, null]);
      const noDates = buildRoadmapExportRows([phase(), colored], { groupBy: 'phase', colorRule: 'status' });
      expect(noDates.map(row => row.tint ?? null)).toEqual([null, null, null]);
    });
  });
});
