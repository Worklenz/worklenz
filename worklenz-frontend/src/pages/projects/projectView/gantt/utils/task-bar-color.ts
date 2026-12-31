/**
 * Task bar colour rule for the Roadmap layout options. Pure and engine-agnostic: give it a
 * task, a rule and the context, and it returns one CSS colour.
 *
 * Phase header bars are NOT resolved here; they always keep the phase colour.
 */
import type { GanttTask } from '../types/gantt-types';

export type TaskColorRule = 'default' | 'phase' | 'status' | 'priority' | 'none';

/** Fallback fill for the "No colour" rule when no chart background is given. */
export const NO_COLOR_BAR_FILL = '#000000';

export const DEFAULT_TASK_COLOR_RULE: TaskColorRule = 'default';

export const TASK_COLOR_RULES: TaskColorRule[] = ['default', 'phase', 'status', 'priority', 'none'];

export interface TaskBarColorContext {
  /** Project colour: the Worklenz default fill, and the fallback for the phase rule. */
  projectColor?: string | null;
  /** Neutral grey taken from the theme tokens, e.g. token.colorTextTertiary. */
  neutralColor: string;
  /** "No colour" fill: the chart's own background, so bars blend into it. */
  noneColor?: string;
}

const usable = (color: string | null | undefined): string | null => {
  const trimmed = color?.trim();
  return trimmed ? trimmed : null;
};

export const resolveTaskBarColor = (
  task: Pick<GanttTask, 'status_color' | 'priority_color' | 'phase_color'>,
  rule: TaskColorRule,
  context: TaskBarColorContext
): string => {
  switch (rule) {
    case 'status':
      return usable(task.status_color) ?? context.neutralColor;
    case 'priority':
      return usable(task.priority_color) ?? context.neutralColor;
    case 'none':
      return usable(context.noneColor) ?? NO_COLOR_BAR_FILL;
    case 'phase':
      return usable(task.phase_color) ?? usable(context.projectColor) ?? context.neutralColor;
    case 'default':
    default:
      return usable(context.projectColor) ?? context.neutralColor;
  }
};
