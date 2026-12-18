import { DependencyType, GanttGroupingMode, GanttTask, GanttViewMode } from '../types/gantt-types';
import { formatDateLocal } from './date-utils';
import { getPhaseBandHex, isPhaseBandRow } from './phase-tint';
import { resolveTaskBarColor, TaskColorRule } from './task-bar-color';

export type RoadmapExportFormat = 'pdf' | 'xlsx';

export interface RoadmapExportDependencyLink {
  name: string;
  relation: string;
  /** Id of the related task, so the PDF can draw the line between the two bars. */
  relatedId?: string;
}

export interface RoadmapExportRowPayload {
  /** Task id (tasks and subtasks only); lets dependency links point at a row. */
  id?: string;
  kind: 'group' | 'task' | 'subtask';
  name: string;
  group: string;
  startDate: string | null;
  endDate: string | null;
  progress: number | null;
  status: string;
  priority: string;
  assignees: string;
  dependencies: string;
  dependencyLinks?: RoadmapExportDependencyLink[];
  parent: string;
  /** Bar colour as the screen resolves it for the active colour rule (tasks); phase colour (groups). */
  color: string | null;
  /** Opaque fill of the phase span band, on Phase group rows only; null / absent for every other row. */
  tint?: string | null;
}

const DEPENDENCY_TYPE_LABEL: Record<DependencyType, string> = {
  blocked_by: 'blocked by',
  finish_to_start: 'finish to start',
  start_to_start: 'start to start',
  finish_to_finish: 'finish to finish',
  start_to_finish: 'start to finish',
};

export interface RoadmapExportPayload {
  project_id: string;
  format: RoadmapExportFormat;
  group_by: GanttGroupingMode;
  grouping_label: string;
  rows: RoadmapExportRowPayload[];
  timeline_start?: string;
  timeline_end?: string;
  /** Project start / end as YYYY-MM-DD, or null when the project has none. */
  project_start?: string | null;
  project_end?: string | null;
  /** The colour rule the rows were resolved with, so the file can label its legend. */
  task_color_rule?: TaskColorRule;
  /** Zoom on screen (day / week / month ...); sets the PDF axis scale. */
  view_mode?: GanttViewMode;
}

/** Fixed fills for the export: the screen's theme tokens are translucent / theme dependent. */
export const EXPORT_NEUTRAL_COLOR = '#8c8c8c';
/** "No colour" bars take the chart background, which on paper is white. */
export const EXPORT_NONE_COLOR = '#ffffff';

export interface RoadmapExportRowOptions {
  groupBy?: GanttGroupingMode;
  colorRule?: TaskColorRule;
  projectColor?: string | null;
}

const toIsoDate = (value: Date | null | undefined): string | null => {
  if (!value || Number.isNaN(value.getTime())) return null;
  return formatDateLocal(value);
};

const normalizeColor = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const trimmed = value.trim();
  const short = /^#([0-9a-f]{3})$/i.exec(trimmed);
  if (short) {
    const [r, g, b] = short[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const full = /^#([0-9a-f]{6})$/i.exec(trimmed);
  return full ? `#${full[1].toLowerCase()}` : null;
};

const progressValue = (value: number | null | undefined): number | null => {
  if (value == null || Number.isNaN(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
};

const assigneeLabel = (task: GanttTask): string =>
  (task.assignees || [])
    .map(assignee => assignee.assignee_name || assignee.name || '')
    .filter(Boolean)
    .join(', ');

const isGroup = (task: GanttTask): boolean => task.type === 'milestone' || task.is_milestone === true;

/**
 * Flatten the roadmap the user is looking at.
 * The Gantt list already contains each section followed by its tasks. Subtasks
 * stay nested on the task, so they are written under their parent. Collapsed
 * sections are still included: the file is meant for people who cannot open
 * the project.
 */
export const buildRoadmapExportRows = (
  tasks: GanttTask[],
  options: RoadmapExportRowOptions = {}
): RoadmapExportRowPayload[] => {
  const { groupBy, colorRule, projectColor } = options;
  const tintPhases = groupBy === 'phase';
  const names = new Map<string, string>();
  tasks.forEach(task => {
    names.set(task.id, task.name);
    (task.children || []).forEach(child => names.set(child.id, child.name));
  });

  const dependencyLinks = (task: GanttTask): RoadmapExportDependencyLink[] => {
    if (task.dependencyRecords?.length) {
      return task.dependencyRecords.flatMap(dep => {
        const name = names.get(dep.related_task_id);
        return name ? [{ name, relation: DEPENDENCY_TYPE_LABEL[dep.dependency_type] || dep.dependency_type || 'depends on', relatedId: dep.related_task_id }] : [];
      });
    }
    return (task.dependencies || []).flatMap(id => {
      const name = names.get(id);
      return name ? [{ name, relation: 'depends on', relatedId: id }] : [];
    });
  };

  const rows: RoadmapExportRowPayload[] = [];
  let currentGroup = '';

  const pushTask = (
    task: GanttTask,
    kind: 'task' | 'subtask',
    parent: string,
    inheritedPhaseColor?: string | null
  ) => {
    const links = dependencyLinks(task);
    const color = colorRule
      ? normalizeColor(
          resolveTaskBarColor(
            { ...task, phase_color: task.phase_color ?? inheritedPhaseColor },
            colorRule,
            { projectColor, neutralColor: EXPORT_NEUTRAL_COLOR, noneColor: EXPORT_NONE_COLOR }
          )
        )
      : null;
    rows.push({
      id: task.id,
      kind,
      name: task.name || '',
      group: currentGroup,
      startDate: toIsoDate(task.start_date),
      endDate: toIsoDate(task.end_date),
      progress: progressValue(task.progress),
      status: task.status || '',
      priority: task.priority || '',
      assignees: assigneeLabel(task),
      dependencies: links.map(link => link.relation === 'depends on' ? link.name : `${link.name} [${link.relation}]`).join('; '),
      dependencyLinks: links,
      parent,
      color,
      tint: null,
    });
  };

  tasks.forEach(task => {
    if (task.type === 'add-task-button') return;

    if (isGroup(task)) {
      currentGroup = task.name || '';
      // Only the phase header row gets a band (its span), and only under Phase grouping.
      const band = tintPhases && isPhaseBandRow(task, 'phase') ? getPhaseBandHex(task.color) : null;
      rows.push({
        kind: 'group',
        name: currentGroup,
        group: currentGroup,
        startDate: toIsoDate(task.start_date),
        endDate: toIsoDate(task.end_date),
        progress: progressValue(task.done_progress),
        status: '',
        priority: '',
        assignees: '',
        dependencies: '',
        parent: '',
        color: normalizeColor(task.color),
        tint: band ? band.fill : null,
      });
      return;
    }

    pushTask(task, 'task', '');
    (task.children || []).forEach(child => {
      if (child.type === 'add-task-button' || isGroup(child)) return;
      pushTask(child, 'subtask', task.name || '', task.phase_color);
    });
  });

  return rows;
};
