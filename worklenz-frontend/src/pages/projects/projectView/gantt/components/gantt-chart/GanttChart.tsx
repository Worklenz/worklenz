import React, {
  memo,
  useMemo,
  forwardRef,
  RefObject,
  useState,
  useCallback,
  useRef,
  useEffect,
  useLayoutEffect,
} from 'react';
import ReactDOM from 'react-dom';
import { Input, Button, Empty, Spin, message, theme } from '@/shared/antd-imports';
import { RightOutlined, CloseOutlined } from '@ant-design/icons';
import { ITaskDependency, IDependencyType } from '@/types/tasks/task-dependency.types';
import { tasksApiService } from '@/api/tasks/tasks.api.service';
import { taskDependenciesApiService } from '@/api/tasks/task-dependencies.api.service';
import { ITask } from '@/types/tasks/task.types';
import { GanttTask, GanttViewMode, GanttPhase, GanttGroupingMode } from '../../types/gantt-types';
import { useGanttContext } from '../../context/GanttContext';
import {
  ProjectDateMarkerLines,
  useProjectDateMarkers,
} from '../gantt-markers/ProjectDateMarkers';
import { useUpdateTaskDatesMutation } from '../../services/roadmap-api.service';
import { isDateSaveInFlight } from '../../utils/pending-task-dates';
import { useAuthService } from '@/hooks/useAuth';
import { canUseFeature } from '@/utils/subscription-utils';
import { formatDateLocal } from '../../utils/date-utils';
import { addAlphaToHex } from '../../utils/color-utils';
import {
  assignLanes,
  BarGeometry,
  Point,
  pointsToPath,
  polylineMidpoint,
  resolveVisibleAnchor,
  routeDependency,
  routeHiddenStub,
} from '../../utils/dependency-routing';
import { resolveTaskBarColor, TASK_COLOR_RULES } from '../../utils/task-bar-color';
import { getPhaseBandForRow } from '../../utils/phase-tint';
import TaskColorRuleSync from './TaskColorRuleSync';
import { useTranslation } from 'react-i18next';
import useTaskCreationPermission from '@/hooks/useTaskCreationPermission';
import { useAppSelector } from '@/hooks/useAppSelector';
import { decodeHtmlEntities } from '@/utils/html-entities';

/** The visible element a dependency line attaches to: the row's bar, else its phase span. */
const findDependencyAnchor = (row: HTMLElement): HTMLElement | null =>
  row.querySelector<HTMLElement>('.gantt-task-bar, .gantt-phase-bar') ??
  row.querySelector<HTMLElement>('.gantt-phase-span');

const buildTaskMap = (tasks: GanttTask[]): Map<string, GanttTask> => {
  const taskMap = new Map<string, GanttTask>();
  const traverseTask = (task: GanttTask) => {
    if (taskMap.has(task.id)) return;
    taskMap.set(task.id, task);

    if (task.children) {
      task.children.forEach(child => traverseTask(child));
    }
    if (task.sub_tasks) {
      task.sub_tasks.forEach(child => traverseTask(child));
    }
  };

  tasks.forEach(task => traverseTask(task));
  return taskMap;
};

const hasDependencyPath = (
  taskMap: Map<string, GanttTask>,
  fromTaskId: string,
  toTaskId: string,
  visited = new Set<string>()
): boolean => {
  if (fromTaskId === toTaskId) {
    return true;
  }
  if (visited.has(fromTaskId)) {
    return false;
  }
  visited.add(fromTaskId);

  const task = taskMap.get(fromTaskId);
  if (!task || !task.dependencies) {
    return false;
  }

  for (const nextId of task.dependencies) {
    if (nextId === toTaskId) {
      return true;
    }
    if (hasDependencyPath(taskMap, nextId, toTaskId, visited)) {
      return true;
    }
  }

  return false;
};

const wouldCreateCircularDependency = (
  taskMap: Map<string, GanttTask>,
  sourceTaskId: string,
  targetTaskId: string
): boolean => {
  // Adding an edge from source -> target creates a cycle if target already reaches source.
  return hasDependencyPath(taskMap, targetTaskId, sourceTaskId);
};

interface DependencyLineSegment {
  dependencyId: string;
  sourceTaskId: string;
  targetTaskId: string;
  /** Visible bars the line is attached to (a collapsed task's ancestor, or the task itself). */
  sourceAnchorId: string | null;
  targetAnchorId: string | null;
  points: Point[];
  arrowPoints: Point[];
  mid: Point;
  /** Set when one end is not on screen: the name of that hidden task, shown as a tooltip. */
  hiddenTaskName?: string;
  type: 'finish_to_start';
}

interface HoveredDependencyControl {
  line: DependencyLineSegment;
  mid: Point;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Extra hit area around task bars so corner dependency connectors stay hoverable. */
const HOVER_CONTROL_SLOP = 22;
const TASK_BAR_HEIGHT_PX = 24;
/** Width of the transparent hover/click path along each dependency line. */
const DEPENDENCY_HIT_WIDTH = 14;

// Shared 3-cell duration used by both the click-to-create handler and the hover-preview
// ghost bar, so the preview always matches what a click will actually commit.
const addThreeCellSpan = (startDate: Date, mode: GanttViewMode): Date => {
  const endDate = new Date(startDate);
  switch (mode) {
    case 'day':
    case 'week':
      // Week zoom ticks by individual day (same as Day, just zoomed further out) rather
      // than one column per week, so "3 cells" means 3 days here too.
      endDate.setDate(endDate.getDate() + 2);
      endDate.setHours(23, 59, 59, 999);
      break;
    case 'month':
      endDate.setMonth(endDate.getMonth() + 3);
      endDate.setDate(endDate.getDate() - 1);
      endDate.setHours(23, 59, 59, 999);
      break;
    case 'quarter':
      endDate.setMonth(endDate.getMonth() + 9);
      endDate.setDate(endDate.getDate() - 1);
      endDate.setHours(23, 59, 59, 999);
      break;
    case 'year':
      endDate.setFullYear(endDate.getFullYear() + 3);
      endDate.setDate(endDate.getDate() - 1);
      endDate.setHours(23, 59, 59, 999);
      break;
    default:
      endDate.setDate(endDate.getDate() + 2);
      endDate.setHours(23, 59, 59, 999);
  }
  return endDate;
};

interface GanttChartProps {
  tasks: GanttTask[];
  viewMode: GanttViewMode;
  onScroll?: (e: React.UIEvent<HTMLDivElement>) => void;
  onPhaseClick?: (phase: GanttTask) => void;
  onTaskClick?: (taskId: string) => void;
  containerRef: RefObject<HTMLDivElement | null>;
  dateRange?: { start: Date; end: Date };
  phases?: GanttPhase[];
  expandedTasks?: Set<string>;
  animatingTasks?: Set<string>;
  onCreateQuickTask?: (
    taskName: string,
    phaseId?: string,
    startDate?: Date,
    endDate?: Date,
    parentTaskId?: string
  ) => void;
  projectId?: string;
  onRefresh?: () => void;
  /**
   * Optimistic save for a dropped/resized bar. Writes the new dates into the roadmap data
   * before resolving, rolls back and rejects on failure. Falls back to a plain mutation.
   */
  onSaveTaskDates?: (taskId: string, start: Date | null, end: Date | null) => Promise<void>;
  /** A dragged/resized bar is close to the start/end of the range: grow the range that way. */
  onRangeEdgeApproach?: (direction: 'start' | 'end') => void;
  /** A drag/resize finished (dropped or cancelled): the range can be recalculated normally. */
  onTaskDragEnd?: () => void;
  isAllCollapsed?: boolean;
  onExpandedTasksChange?: (expanded: Set<string>) => void;
}

interface GridColumnProps {
  index: number;
  columnWidth: number;
  highlight?: 'today' | 'weekend' | 'alt' | null;
}

// Calendar-day key (yyyy-mm-dd, local) used to compare dates without Date identity.
const dayKey = (date: Date | null | undefined): string | null =>
  date && !Number.isNaN(date.getTime()) ? formatDateLocal(date) : null;

const GridColumn: React.FC<GridColumnProps> = memo(({ columnWidth, highlight }) => {
  const { token } = theme.useToken();
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const backgroundColor =
    highlight === 'today'
      ? `${token.colorPrimary}1F`
      : highlight === 'weekend' || highlight === 'alt'
        ? token.colorFillQuaternary
        : undefined;
  // A full-height vertical line per day column reads as much busier/heavier in dark
  // mode than the same token color does for a single border elsewhere, so dim it down
  // instead of using colorBorderSecondary at full strength.
  const borderColor = themeMode === 'dark' ? `${token.colorBorderSecondary}40` : token.colorBorderSecondary;

  return (
    <div
      className="flex-shrink-0 h-full"
      style={{
        width: `${columnWidth}px`,
        borderRight: `1px solid ${borderColor}`,
        backgroundColor,
      }}
    />
  );
});

GridColumn.displayName = 'GridColumn';

interface TaskBarRowProps {
  task: GanttTask;
  viewMode: GanttViewMode;
  columnWidth: number;
  columnsCount: number;
  dateRange?: { start: Date; end: Date };
  animationClass?: string;
  onPhaseClick?: (phase: GanttTask) => void;
  onTaskClick?: (taskId: string) => void;
  onTaskDateUpdate?: (taskId: string, startDate: Date | null, endDate: Date | null) => void;
  calculateDateFromPosition?: (x: number, columnWidth: number) => Date;
  timelineCalculator?: any; // Pass timeline calculator
  setHighlightedDateRange?: (range: { start: Date; end: Date } | null) => void;
  onDependencyDragStart?: (
    sourceTaskId: string,
    type: 'finish_to_start' | 'start_to_finish',
    startPoint: { x: number; y: number }
  ) => void;
  onDependencyDragMove?: (position: { x: number; y: number }) => void;
  onDependencyDragEnd?: () => void;
  canCreateTask?: boolean;
  dependencySourceTaskId?: string | null;
  dependencyTargetTaskId?: string | null;
  expandedTasks?: Set<string>;
  onExpandedTasksChange?: (expanded: Set<string>) => void;
  /** Inputs for the task colour rule. Every rule's fill is set on the bar as a CSS variable. */
  projectColor?: string | null;
  neutralColor?: string;
  noneColor?: string;
  /** Phase grouping draws a tinted span band on each phase header row. */
  groupingMode?: GanttGroupingMode;
  onRangeEdgeApproach?: (direction: 'start' | 'end') => void;
  onTaskDragEnd?: () => void;
}

const TaskBarRow: React.FC<TaskBarRowProps> = memo(
  ({
    task,
    viewMode,
    columnWidth,
    columnsCount,
    dateRange,
    animationClass = '',
    onPhaseClick,
    onTaskClick,
    onTaskDateUpdate,
    calculateDateFromPosition,
    timelineCalculator,
    setHighlightedDateRange,
    onDependencyDragStart,
    onDependencyDragMove,
    onDependencyDragEnd,
    canCreateTask = true,
    dependencySourceTaskId,
    dependencyTargetTaskId,
    expandedTasks,
    onExpandedTasksChange,
    projectColor,
    neutralColor,
    noneColor,
    groupingMode,
    onRangeEdgeApproach,
    onTaskDragEnd,
  }) => {
    const { t } = useTranslation('gantt');
    const rowThemeMode = useAppSelector(state => state.themeReducer.mode);
    const { token } = theme.useToken();
    const isPhase = task.type === 'milestone' || task.is_milestone;
    // Status and priority by name, so colour is never the only signal for either.
    const taskSignalsSuffix = [
      task.status ? t('task.tooltipStatus', { defaultValue: 'Status: {{status}}', status: task.status }) : null,
      task.priority ? t('task.tooltipPriority', { defaultValue: 'Priority: {{priority}}', priority: task.priority }) : null,
    ]
      .filter(Boolean)
      .map(line => `\n${line}`)
      .join('');
    // One fill per colour rule, picked in CSS from the chart's data-task-color-rule (see
    // TaskColorRuleSync), so switching rules never re-renders the bars.
    const barFillVars = useMemo(() => {
      const context = { projectColor, neutralColor: neutralColor ?? '#8c8c8c', noneColor };
      // Ink and outline for the "No colour" rule, whose fill is the chart background.
      const vars: Record<string, string> = {
        '--gantt-bar-ink': token.colorText,
        '--gantt-bar-outline': token.colorBorder,
      };
      TASK_COLOR_RULES.forEach(rule => {
        vars[`--gantt-bar-fill-${rule}`] = resolveTaskBarColor(task, rule, context);
      });
      return vars;
    }, [task, projectColor, neutralColor, noneColor, token.colorText, token.colorBorder]);
    const subtasks = task.children ?? task.sub_tasks ?? [];
    const hasSubtasks = subtasks.length > 0;
    // Collapsed by default: a task's own id (and a phase's) must be explicitly present
    // in expandedTasks to be considered expanded — never assume expanded when the set
    // itself happens to be missing, so subtasks never show open on first render.
    const isExpanded = expandedTasks ? expandedTasks.has(task.id) : false;

    const handleToggleSubtasks = useCallback(() => {
      if (!onExpandedTasksChange) return;
      const next = new Set(expandedTasks || []);
      if (isExpanded) {
        next.delete(task.id);
      } else {
        next.add(task.id);
      }
      onExpandedTasksChange(next);
    }, [expandedTasks, isExpanded, onExpandedTasksChange, task.id]);

    const [isResizing, setIsResizing] = useState<'left' | 'right' | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const [isCreatingDependency, setIsCreatingDependency] = useState(false);
    // Drives the resize grip / dependency handle reveal directly from state rather
    // than a CSS :hover selector, so visibility can never get stuck on from a stray
    // cascade match — it is set/cleared only by this bar's own mouse events.
    const [isBarHovered, setIsBarHovered] = useState(false);
    const [dependencyDragType, setDependencyDragType] = useState<'finish_to_start' | 'start_to_finish' | null>(null);
    const [dependencyDragPosition, setDependencyDragPosition] = useState<{ x: number; y: number } | null>(null);
    const [tempDates, setTempDates] = useState<{ start: Date | null; end: Date | null }>({
      start: task.start_date,
      end: task.end_date,
    });
    const taskRowRef = useRef<HTMLDivElement>(null);
    const [scrollOffset, setScrollOffset] = useState({ x: 0, y: 0 });
    const dragStartRef = useRef<{
      x: number;
      originalStart: Date | null;
      originalEnd: Date | null;
      origLeft: number;
      origWidth: number;
      scrollLeft: number;
    }>({
      x: 0,
      originalStart: null,
      originalEnd: null,
      origLeft: 0,
      origWidth: 0,
      scrollLeft: 0,
    });
    // Smooth-drag plumbing: while a drag/resize is in flight the bar is moved by writing
    // straight to its DOM node once per animation frame (pixel-smooth, no React render per
    // mouse move). React state only changes when the snapped day changes (date tooltip) and
    // once on drop (the committed, day-snapped dates).
    const zoneRef = useRef<HTMLDivElement>(null);
    const barRef = useRef<HTMLDivElement>(null);
    const geomRef = useRef({ left: 0, width: 0 }); // geometry React last rendered
    const dragModeRef = useRef<'drag' | 'left' | 'right' | null>(null);
    const visualDeltaRef = useRef(0);
    const rafRef = useRef<number | null>(null);
    const lastClientXRef = useRef(0);
    const scrollElRef = useRef<HTMLElement | null>(null);
    const autoScrollRafRef = useRef<number | null>(null);
    const previewRef = useRef<{ start: Date | null; end: Date | null } | null>(null);
    const [previewDates, setPreviewDates] = useState<{ start: Date | null; end: Date | null } | null>(
      null
    );
    const dependencyDragStartRef = useRef<{
      x: number;
      y: number;
      type: 'finish_to_start' | 'start_to_finish';
    } | null>(null);
    const isActiveRef = useRef(false);
    const hasDraggedRef = useRef(false); // Track if the user actually dragged

    // Calculate effective dates: prefer the task's own start/end dates, but
    // fall back to aggregated subtask dates only when the task itself has no dates.
    const effectiveStart = useMemo(() => {
      if (tempDates.start) {
        return tempDates.start;
      }

      if (subtasks && subtasks.length > 0) {
        let earliest: Date | null = null;
        subtasks.forEach(child => {
          if (child.start_date) {
            const childStart = new Date(child.start_date);
            if (!earliest || childStart < earliest) {
              earliest = childStart;
            }
          }
        });
        if (earliest) return earliest;
      }

      return null;
    }, [subtasks, tempDates.start]);

    const effectiveEnd = useMemo(() => {
      if (tempDates.end) {
        return tempDates.end;
      }

      if (subtasks && subtasks.length > 0) {
        let latest: Date | null = null;
        subtasks.forEach(child => {
          if (child.end_date) {
            const childEnd = new Date(child.end_date);
            if (!latest || childEnd > latest) {
              latest = childEnd;
            }
          }
        });
        if (latest) return latest;
      }

      return null;
    }, [subtasks, tempDates.end]);

    const taskStartDay = dayKey(task.start_date);
    const taskEndDay = dayKey(task.end_date);

    // Update temp dates when task changes (but not for phases - they should use actual dates)
    useEffect(() => {
      // Only update tempDates for regular tasks, not phases
      // AND only when not actively dragging/resizing
      // AND not while a save for this task is in flight (the optimistic dates are
      // authoritative until the server answers)
      if (!isPhase && !isDragging && !isResizing && !isDateSaveInFlight(task.id)) {
        // Compare by calendar day: the Date objects are rebuilt on every transform, so
        // identity/time-of-day differences must not count as a change.
        const startChanged = dayKey(tempDates.start) !== taskStartDay;
        const endChanged = dayKey(tempDates.end) !== taskEndDay;

        if (startChanged || endChanged) {
          setTempDates({ start: task.start_date, end: task.end_date });
        }
      }
    }, [taskStartDay, taskEndDay, task.id, isPhase, isDragging, isResizing]);

    // Update task row position when popup is shown

    // Create stable refs for current values
    const currentStateRef = useRef({
      isResizing,
      isDragging,
      tempDates,
      dateRange,
      viewMode,
      columnWidth,
      timelineCalculator,
    });

    // Update refs on each render
    useEffect(() => {
      currentStateRef.current = {
        isResizing,
        isDragging,
        tempDates,
        dateRange,
        viewMode,
        columnWidth,
        timelineCalculator,
      };
    });

    // Write the in-flight pixel position straight to the DOM (one write per frame).
    const applyDragFrame = useCallback(() => {
      rafRef.current = null;
      const zone = zoneRef.current;
      const bar = barRef.current;
      const mode = dragModeRef.current;
      if (!zone || !bar || !mode) return;
      const { origLeft, origWidth } = dragStartRef.current;
      const dx = visualDeltaRef.current;
      if (mode === 'drag') {
        zone.style.translate = `${dx}px 0px`;
      } else if (mode === 'left') {
        zone.style.left = `${origLeft - HOVER_CONTROL_SLOP + dx}px`;
        zone.style.width = `${origWidth - dx + HOVER_CONTROL_SLOP * 2}px`;
        bar.style.width = `${origWidth - dx}px`;
      } else {
        zone.style.width = `${origWidth + dx + HOVER_CONTROL_SLOP * 2}px`;
        bar.style.width = `${origWidth + dx}px`;
      }
    }, []);

    // Put the DOM back to what React last rendered (drops any in-flight drag overrides).
    const restoreGeometry = useCallback(() => {
      const zone = zoneRef.current;
      if (!zone) return;
      zone.style.translate = '';
      const { left, width } = geomRef.current;
      zone.style.left = `${left - HOVER_CONTROL_SLOP}px`;
      zone.style.width = `${width + HOVER_CONTROL_SLOP * 2}px`;
      if (barRef.current) barRef.current.style.width = `${width}px`;
    }, []);

    // Recompute the drag from the last pointer position plus any auto-scroll travelled.
    const processDrag = useCallback(() => {
      const mode = dragModeRef.current;
      if (!isActiveRef.current || !mode || !currentStateRef.current.dateRange) return;

      const { columnWidth: currentColumnWidth, timelineCalculator: currentCalculator } =
        currentStateRef.current;
      const { originalStart, originalEnd, origWidth } = dragStartRef.current;
      const scrollDelta = scrollElRef.current
        ? scrollElRef.current.scrollLeft - dragStartRef.current.scrollLeft
        : 0;
      const rawDeltaX = lastClientXRef.current - dragStartRef.current.x + scrollDelta;

      // Ignore tiny movements so a plain click is never mistaken for a drag.
      if (!hasDraggedRef.current) {
        if (Math.abs(rawDeltaX) <= 5) return;
        hasDraggedRef.current = true;
      }

      // Real pixels-per-day rate, valid at every zoom level (matches Planner > Timeline).
      const pxPerDay = currentCalculator ? currentCalculator.getPxPerDay() : currentColumnWidth;

      // The bar follows the pointer pixel-for-pixel; resizes keep at least one day of width.
      const minShrink = Math.max(0, origWidth - pxPerDay);
      let dx = rawDeltaX;
      if (mode === 'left') dx = Math.min(rawDeltaX, minShrink);
      else if (mode === 'right') dx = Math.max(rawDeltaX, -minShrink);
      visualDeltaRef.current = dx;
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(applyDragFrame);
      }

      // Snapped dates (what will be saved on drop) — only touch React when they change.
      const deltaUnits = Math.round(dx / pxPerDay);
      let next: { start: Date | null; end: Date | null } | null = null;
      if (mode === 'left' && originalStart && originalEnd) {
        const newStart = new Date(originalStart);
        newStart.setDate(newStart.getDate() + deltaUnits);
        if (newStart < originalEnd) next = { start: newStart, end: originalEnd };
      } else if (mode === 'right' && originalStart && originalEnd) {
        const newEnd = new Date(originalEnd);
        newEnd.setDate(newEnd.getDate() + deltaUnits);
        if (newEnd > originalStart) next = { start: originalStart, end: newEnd };
      } else if (mode === 'drag' && originalStart && originalEnd) {
        const newStart = new Date(originalStart);
        const newEnd = new Date(originalEnd);
        newStart.setDate(newStart.getDate() + deltaUnits);
        newEnd.setDate(newEnd.getDate() + deltaUnits);
        next = { start: newStart, end: newEnd };
      }

      // Near the edge of the range: ask for more room in that direction so the bar can keep
      // going. Idempotent (the parent extends from its current range), so calling this on
      // every move before the wider range has rendered is harmless.
      if (onRangeEdgeApproach && currentCalculator) {
        const { origLeft: startLeft } = dragStartRef.current;
        const barLeft = mode === 'right' ? startLeft : startLeft + dx;
        const barRight = mode === 'left' ? startLeft + origWidth : startLeft + origWidth + dx;
        const edgePx = Math.max(48, pxPerDay * 3);
        if (mode !== 'right' && barLeft < edgePx) onRangeEdgeApproach('start');
        if (mode !== 'left' && barRight > currentCalculator.getTotalWidth() - edgePx) {
          onRangeEdgeApproach('end');
        }
      }

      const prev = previewRef.current;
      if (
        next &&
        (next.start?.getTime() !== prev?.start?.getTime() ||
          next.end?.getTime() !== prev?.end?.getTime())
      ) {
        previewRef.current = next;
        setPreviewDates(next);
        if (setHighlightedDateRange && next.start && next.end) {
          setHighlightedDateRange({ start: next.start, end: next.end });
        }
      }
    }, [setHighlightedDateRange, applyDragFrame, onRangeEdgeApproach]);

    // Auto-scroll the timeline while the pointer is held near its left/right edge.
    const autoScrollTick = useCallback(() => {
      autoScrollRafRef.current = null;
      const el = scrollElRef.current;
      if (!isActiveRef.current || !dragModeRef.current || !el) return;
      if (hasDraggedRef.current) {
        const rect = el.getBoundingClientRect();
        const EDGE = 48;
        const MAX_SPEED = 22;
        const x = lastClientXRef.current;
        let speed = 0;
        if (x < rect.left + EDGE) speed = -MAX_SPEED * Math.min(1, (rect.left + EDGE - x) / EDGE);
        else if (x > rect.right - EDGE) speed = MAX_SPEED * Math.min(1, (x - (rect.right - EDGE)) / EDGE);
        if (speed !== 0) {
          const before = el.scrollLeft;
          el.scrollLeft = before + speed;
          if (el.scrollLeft !== before) processDrag();
        }
      }
      autoScrollRafRef.current = requestAnimationFrame(() => gestureHandlersRef.current.autoScroll());
    }, [processDrag]);

    const handleMouseMove = useCallback(
      (e: PointerEvent) => {
        lastClientXRef.current = e.clientX;
        processDrag();
      },
      [processDrag]
    );

    // Esc cancels the drag: nothing is saved and the bar snaps back.
    const cancelDragRef = useRef(false);
    const handleKeyDown = useCallback((e: KeyboardEvent) => {
      if (e.key === 'Escape' && isActiveRef.current) {
        cancelDragRef.current = true;
        document.dispatchEvent(new PointerEvent('pointercancel'));
      }
    }, []);

    const handleMouseUp = useCallback((e?: Event) => {
      if (!isActiveRef.current) return;

      isActiveRef.current = false;
      dragModeRef.current = null;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (autoScrollRafRef.current !== null) {
        cancelAnimationFrame(autoScrollRafRef.current);
        autoScrollRafRef.current = null;
      }
      scrollElRef.current = null;
      // Escape and browser-initiated pointercancel both abort without saving.
      const cancelled = cancelDragRef.current || e?.type === 'pointercancel';
      cancelDragRef.current = false;

      // Remove global event listeners
      document.removeEventListener('pointermove', gesture.move);
      document.removeEventListener('pointerup', gesture.up);
      document.removeEventListener('pointercancel', gesture.up);
      document.removeEventListener('keydown', handleKeyDown);

      // Remove body classes
      document.body.classList.remove('gantt-dragging', 'gantt-resizing');

      // The click that follows pointerup can land on the empty row underneath the (snapped)
      // bar, bypassing the bar's own hasDraggedRef guard. Mark the drop on document.body
      // until the next task so the row's click handler can bail out of "add task".
      if (hasDraggedRef.current) {
        document.body.classList.add('gantt-just-dragged');
        setTimeout(() => {
          document.body.classList.remove('gantt-just-dragged');
        }, 0);
      }

      // Clear highlighted range when drag ends
      if (setHighlightedDateRange) {
        setHighlightedDateRange(null);
      }

      const final = hasDraggedRef.current && !cancelled ? previewRef.current : null;
      previewRef.current = null;
      const datesChanged =
        !!final &&
        (final.start?.getTime() !== task.start_date?.getTime() ||
          final.end?.getTime() !== task.end_date?.getTime());

      if (final && datesChanged) {
        // Snap on drop: commit the day-snapped dates. The pixel overrides stay until the
        // layout effect below clears them in the same commit, so the bar never flashes back.
        setTempDates(final);
        if (onTaskDateUpdate) onTaskDateUpdate(task.id, final.start, final.end);
      } else {
        restoreGeometry();
      }

      // Drop the temporary range extension in the same batch as the committed dates, so the
      // range is recalculated from the new dates with the normal rule (no intermediate shrink).
      if (onTaskDragEnd) onTaskDragEnd();

      // Reset dragging state after a small delay to prevent click from firing
      setTimeout(() => {
        setIsResizing(null);
        setIsDragging(false);
        setPreviewDates(null);
        // hasDraggedRef only guards the click that follows a drag. The dropped dates are
        // already in the roadmap data (optimistic save), so nothing needs holding back.
        hasDraggedRef.current = false;
      }, 50);
    }, [
      handleMouseMove,
      onTaskDateUpdate,
      task.id,
      task.start_date,
      task.end_date,
      setHighlightedDateRange,
      restoreGeometry,
      handleKeyDown,
      onTaskDragEnd,
    ]);

    // The range start moved while a drag is in flight (it was extended toward the start): every
    // pixel position, and the scroll offset the parent restores, shifts by the same amount.
    // Shift the drag's own baselines too so the bar keeps following the pointer.
    const lastRangeStartRef = useRef<Date | undefined>(dateRange?.start);
    useLayoutEffect(() => {
      const prevStart = lastRangeStartRef.current;
      lastRangeStartRef.current = dateRange?.start;
      if (!isActiveRef.current || !prevStart || !dateRange || !timelineCalculator) return;
      const shiftDays = Math.round(
        (Date.UTC(prevStart.getFullYear(), prevStart.getMonth(), prevStart.getDate()) -
          Date.UTC(
            dateRange.start.getFullYear(),
            dateRange.start.getMonth(),
            dateRange.start.getDate()
          )) /
          86400000
      );
      if (shiftDays === 0) return;
      const shiftPx = shiftDays * timelineCalculator.getPxPerDay();
      dragStartRef.current.origLeft += shiftPx;
      dragStartRef.current.scrollLeft += shiftPx;
    }, [dateRange?.start?.getTime()]);

    // Clear in-flight pixel overrides as soon as the committed dates render.
    useLayoutEffect(() => {
      if (!isActiveRef.current) restoreGeometry();
    }, [tempDates, restoreGeometry]);

    const handleDependencyMouseMove = useCallback((e: MouseEvent) => {
      // Guard on the ref, not the isCreatingDependency STATE: these listeners are attached
      // to `document` from inside handleDependencyMouseDown in the same synchronous call
      // that fires setIsCreatingDependency(true), and state updates are async - so the
      // exact function instances passed to addEventListener stay closed over the OLD
      // (false) state forever, making a state-based guard here permanently false and
      // silently no-op every mousemove/mouseup for the whole drag. dependencyDragStartRef
      // is a plain ref, set synchronously in handleDependencyMouseDown before these
      // listeners are attached, so reading .current here always sees the live value.
      if (!dependencyDragStartRef.current) return;
      const nextPosition = { x: e.clientX, y: e.clientY };
      setDependencyDragPosition(nextPosition);
      onDependencyDragMove?.(nextPosition);
    }, [onDependencyDragMove]);

    const handleDependencyMouseUp = useCallback(() => {
      if (!dependencyDragStartRef.current) return;

      document.removeEventListener('mousemove', gesture.dependencyMove);
      document.removeEventListener('mouseup', gesture.dependencyUp);
      document.body.classList.remove('gantt-dependency-creating');

      setIsCreatingDependency(false);
      setDependencyDragType(null);
      setDependencyDragPosition(null);
      dependencyDragStartRef.current = null;
      onDependencyDragEnd?.();
    }, [handleDependencyMouseMove, onDependencyDragEnd]);

    const handleDependencyMouseDown = useCallback(
      (e: React.MouseEvent, type: 'finish_to_start' | 'start_to_finish') => {
        if (!canCreateTask) return;
        e.stopPropagation();
        e.preventDefault();

        const targetRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const startX = targetRect.left + targetRect.width / 2;
        const startY = targetRect.top + targetRect.height / 2;

        setIsCreatingDependency(true);
        setDependencyDragType(type);
        setDependencyDragPosition({ x: e.clientX, y: e.clientY });
        dependencyDragStartRef.current = {
          x: startX,
          y: startY,
          type,
        };

        onDependencyDragStart?.(task.id, type, { x: startX, y: startY });

        document.body.classList.add('gantt-dependency-creating');
        document.addEventListener('mousemove', gesture.dependencyMove);
        document.addEventListener('mouseup', gesture.dependencyUp);
      },
      [canCreateTask, handleDependencyMouseMove, handleDependencyMouseUp, onDependencyDragStart, task.id]
    );

    // A gesture's document listeners are these wrappers, which never change, and they call the
    // newest handlers. A refetch or re-render mid-gesture therefore cannot detach the gesture.
    const gestureHandlersRef = useRef({
      move: handleMouseMove,
      up: handleMouseUp,
      autoScroll: autoScrollTick,
      dependencyMove: handleDependencyMouseMove,
      dependencyUp: handleDependencyMouseUp,
      dragEnd: onTaskDragEnd,
      highlight: setHighlightedDateRange,
    });
    useLayoutEffect(() => {
      gestureHandlersRef.current = {
        move: handleMouseMove,
        up: handleMouseUp,
        autoScroll: autoScrollTick,
        dependencyMove: handleDependencyMouseMove,
        dependencyUp: handleDependencyMouseUp,
        dragEnd: onTaskDragEnd,
        highlight: setHighlightedDateRange,
      };
    });
    const [gesture] = useState(() => ({
      move: (e: PointerEvent) => gestureHandlersRef.current.move(e),
      up: (e: Event) => gestureHandlersRef.current.up(e),
      dependencyMove: (e: MouseEvent) => gestureHandlersRef.current.dependencyMove(e),
      dependencyUp: () => gestureHandlersRef.current.dependencyUp(),
    }));

    // The row itself is going away: cancel whatever gesture it owns.
    useEffect(() => {
      return () => {
        const wasDragging = isActiveRef.current;
        const wasLinking = !!dependencyDragStartRef.current;
        isActiveRef.current = false;
        dependencyDragStartRef.current = null;
        if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
        if (autoScrollRafRef.current !== null) cancelAnimationFrame(autoScrollRafRef.current);
        rafRef.current = null;
        autoScrollRafRef.current = null;
        document.removeEventListener('keydown', handleKeyDown);
        document.removeEventListener('pointermove', gesture.move);
        document.removeEventListener('pointerup', gesture.up);
        document.removeEventListener('pointercancel', gesture.up);
        document.removeEventListener('mousemove', gesture.dependencyMove);
        document.removeEventListener('mouseup', gesture.dependencyUp);
        // Body classes are shared by all rows: only clear the ones this row set.
        if (wasDragging) {
          document.body.classList.remove('gantt-dragging', 'gantt-resizing');
          gestureHandlersRef.current.highlight?.(null);
          gestureHandlersRef.current.dragEnd?.();
        }
        if (wasLinking) document.body.classList.remove('gantt-dependency-creating');
      };
    }, [gesture, handleKeyDown]);

    const handleMouseDown = useCallback(
      (e: React.PointerEvent, type: 'left' | 'right' | 'drag') => {
        if (!canCreateTask) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();

        isActiveRef.current = true;
        hasDraggedRef.current = false; // Reset drag tracking
        dragModeRef.current = type;
        visualDeltaRef.current = 0;
        previewRef.current = { start: effectiveStart, end: effectiveEnd };
        setPreviewDates(previewRef.current);

        if (type === 'drag') {
          setIsDragging(true);
          document.body.classList.add('gantt-dragging');
        } else {
          setIsResizing(type);
          document.body.classList.add('gantt-resizing');
        }

        dragStartRef.current = {
          x: e.clientX,
          originalStart: effectiveStart,
          originalEnd: effectiveEnd,
          origLeft: geomRef.current.left,
          origWidth: geomRef.current.width,
          scrollLeft: 0,
        };
        lastClientXRef.current = e.clientX;
        cancelDragRef.current = false;
        scrollElRef.current = zoneRef.current?.closest<HTMLElement>('.gantt-chart-scroll') ?? null;
        dragStartRef.current.scrollLeft = scrollElRef.current?.scrollLeft ?? 0;
        if (scrollElRef.current) {
          autoScrollRafRef.current = requestAnimationFrame(autoScrollTick);
        }
        document.addEventListener('keydown', handleKeyDown);

        // Add global pointer event listeners
        document.addEventListener('pointermove', gesture.move);
        document.addEventListener('pointerup', gesture.up);
        document.addEventListener('pointercancel', gesture.up);
      },
      [canCreateTask, effectiveStart, effectiveEnd, handleMouseMove, handleMouseUp, autoScrollTick, handleKeyDown]
    );

    // Phase span band: on the phase header row only, from the phase's start to its end date.
    // Not a task bar: it ignores the pointer so row clicks still work. Dependency lines to a
    // collapsed phase anchor to it (findDependencyAnchor).
    const renderPhaseSpan = () => {
      if (!timelineCalculator || !groupingMode) return null;
      const band = getPhaseBandForRow(task, groupingMode, rowThemeMode === 'dark' ? 'dark' : 'light');
      if (!band || !task.start_date || !task.end_date) return null;
      const position = timelineCalculator.calculateTaskPosition(task.start_date, task.end_date);
      if (!position) return null;
      return (
        <div
          className="gantt-phase-span absolute pointer-events-none"
          data-phase-span=""
          title={task.name}
          style={{
            left: `${position.left}px`,
            width: `${Math.max(position.width, 2)}px`,
            top: '0.5rem',
            bottom: '0.5rem',
            backgroundColor: band.fill,
            borderTop: `2px solid ${band.line}`,
            borderRadius: 3,
          }}
        />
      );
    };

    const renderMilestone = () => {
      // Hide section header bars (status, priority groups) and phase bars - don't render their bars
      if (task.id.startsWith('status-') || task.id.startsWith('priority-') || task.type === 'milestone' || task.is_milestone) {
        return null;
      }

      if (!dateRange) return null;

      // Use actual task dates, not tempDates for phase rendering
      const actualStartDate = task.start_date;
      const actualEndDate = task.end_date;

      // For milestones without dates, show a placeholder
      if (!actualStartDate || !actualEndDate) {
        return (
          <div
            className="absolute inset-0 flex items-center opacity-0 hover:opacity-100 transition-opacity cursor-pointer"
            title={t('task.clickTimelineSetDates', 'Click on timeline to set dates for this phase')}
          >
            <div className="text-xs text-gray-400 bg-white dark:bg-gray-800 px-2 py-1 rounded shadow-sm border border-gray-200 dark:border-gray-600 ml-2">
              {t('task.clickTimelineAddDates', 'Click timeline to add dates')}
            </div>
          </div>
        );
      }

      // Use unified timeline calculator for consistent positioning
      let left = 0;
      let width = columnWidth;

      if (timelineCalculator) {
        const position = timelineCalculator.calculateTaskPosition(actualStartDate, actualEndDate);

        if (position.isValid) {
          left = position.left;
          width = position.width;
        }
      } else {
        // Fallback to percentage-based positioning
        const startOfRange = new Date(dateRange.start);
        startOfRange.setHours(0, 0, 0, 0);

        const startOfMilestone = new Date(actualStartDate);
        startOfMilestone.setHours(0, 0, 0, 0);

        const endOfMilestone = new Date(actualEndDate);
        endOfMilestone.setHours(23, 59, 59, 999);

        const totalTimeSpan = dateRange.end.getTime() - dateRange.start.getTime();
        const milestoneStartOffset = startOfMilestone.getTime() - startOfRange.getTime();
        const milestoneEndOffset = endOfMilestone.getTime() - startOfRange.getTime();

        const totalWidth = columnsCount * columnWidth;
        const startPercent = Math.max(0, Math.min(1, milestoneStartOffset / totalTimeSpan));
        const endPercent = Math.max(0, Math.min(1, milestoneEndOffset / totalTimeSpan));

        left = Math.max(0, startPercent * totalWidth);
        width = Math.max(columnWidth * 0.5, (endPercent - startPercent) * totalWidth);
      }

      return (
        <div
          className="absolute inset-y-2 z-10 gantt-phase-bar"
          style={{
            left: `${left}px`,
            width: `${width}px`,
          }}
          title={t('task.phaseTitle', 'Phase: {{name}} - {{startDate}} to {{endDate}}', {
            name: decodeHtmlEntities(task.name),
            startDate: actualStartDate.toLocaleDateString(),
            endDate: actualEndDate.toLocaleDateString(),
          })}
        >
          {/* Main phase bar with gradient and distinctive styling */}
          <div
            className="h-full rounded-lg flex items-center text-xs text-white font-bold shadow-lg border-2 relative overflow-hidden"
            style={{
              background: `linear-gradient(135deg, ${task.color || '#3a7eee'} 0%, ${addAlphaToHex(task.color || '#3a7eee', 0.8)} 100%)`,
              borderColor: task.color || '#3a7eee',
              boxShadow: `0 4px 12px ${addAlphaToHex(task.color || '#3a7eee', 0.3)}`,
            }}
          >
            {/* Left accent stripe */}
            <div className="absolute left-0 top-0 bottom-0 w-1 bg-white opacity-60" />

            {/* Phase content - non-draggable */}
            <div className="flex-1 flex items-center px-3 min-w-0 h-full pointer-events-none relative">
              {/* Phase name */}
              <div className="truncate flex-1 select-none font-bold tracking-wide text-shadow">
                {decodeHtmlEntities(task.name)}
              </div>

              {/* Progress indicator if phase has children */}
              {subtasks.length > 0 && (
                <div className="flex-shrink-0 ml-2 text-xs gantt-phase-progress">
                  {Math.round(
                    (subtasks.filter((child: any) => child.progress === 100).length /
                      subtasks.length) *
                      100
                  )}
                  %
                </div>
              )}
            </div>

            {/* Subtle pattern overlay */}
            <div
              className="absolute inset-0 opacity-10"
              style={{
                backgroundImage: `repeating-linear-gradient(
                  45deg,
                  transparent,
                  transparent 4px,
                  rgba(255, 255, 255, 0.1) 4px,
                  rgba(255, 255, 255, 0.1) 8px
                )`,
              }}
            />

            {/* Right accent stripe */}
            <div className="absolute right-0 top-0 bottom-0 w-1 bg-white opacity-60" />
          </div>
        </div>
      );
    };

    const renderTaskBar = () => {
      if (!dateRange) return null;

      // For tasks without dates, show a hover preview and placeholder
      if (!effectiveStart || !effectiveEnd) {
        // For guests without edit permissions, show a read-only placeholder bar
        if (!onTaskDateUpdate) {
          const getDurationText = () => {
            switch (viewMode) {
              case 'day':
              case 'week':
                return '3 days';
              case 'month':
                return '3 months';
              case 'quarter':
                return '3 quarters';
              case 'year':
                return '3 years';
              default:
                return '3 days';
            }
          };

          return (
            <div className="absolute inset-0 gantt-task-preview-container group">
              {/* Guest-view placeholder: show task name and default duration hint */}
              <div
                className="px-2 py-1 mt-1 rounded bg-gray-300 dark:bg-gray-600 text-gray-700 dark:text-gray-300 text-xs font-medium whitespace-nowrap overflow-hidden text-ellipsis cursor-default"
                title={t('task.undatedTaskReadOnly', 'Task without dates (read-only for guests)', {
                  name: decodeHtmlEntities(task.name),
                  duration: getDurationText()
                })}
              >
                {decodeHtmlEntities(task.name)} ({getDurationText()})
              </div>
            </div>
          );
        }

        const getDurationText = () => {
          switch (viewMode) {
            case 'day':
            case 'week':
              // Week zoom ticks by individual day, same as Day — not one column per week.
              return '3 days';
            case 'month':
              return '3 months';
            case 'quarter':
              return '3 quarters';
            case 'year':
              return '3 years';
            default:
              return '3 days';
          }
        };

        return (
          <div className="absolute inset-0 gantt-task-preview-container group">
            {/* Hover preview — a single dashed rollover pill that tracks the mouse and
                carries its own label, matching the "+ Add Task" ghost's look/behavior
                (GanttChart.tsx's .gantt-row-create-ghost) instead of pairing a moving
                box with a separate static hint, so dateless and already-dated rows read
                the same way on hover. */}
            <div
              className="gantt-task-preview-tracker"
              title={t(
                'task.setTaskDateHint',
                'Click on timeline to set a {{duration}} date range for this task',
                { duration: getDurationText() }
              )}
              onMouseMove={e => {
                const rect = e.currentTarget.getBoundingClientRect();
                const x = e.clientX - rect.left;

                // Calculate which column the mouse is over
                const columnIndex = Math.floor(x / columnWidth);

                // Always show exactly 3 cells width
                const previewWidth = 3 * columnWidth;

                // Position preview starting at the current column, but ensure it doesn't go off screen
                let previewLeft = columnIndex * columnWidth;

                // If preview would extend beyond the right edge, shift it left
                if (previewLeft + previewWidth > rect.width) {
                  previewLeft = Math.max(0, rect.width - previewWidth);
                }

                // Update preview bar position with exact dimensions
                const previewElement = e.currentTarget.querySelector(
                  '.gantt-task-preview-bar'
                ) as HTMLElement;
                if (previewElement) {
                  previewElement.style.left = `${previewLeft}px`;
                  previewElement.style.width = `${previewWidth}px`;
                  previewElement.style.opacity = '1';
                }

                // Sync the date-header highlight with the previewed span
                if (calculateDateFromPosition && setHighlightedDateRange) {
                  const previewStart = calculateDateFromPosition(previewLeft, columnWidth);
                  previewStart.setHours(0, 0, 0, 0);
                  const previewEnd = addThreeCellSpan(previewStart, viewMode);
                  setHighlightedDateRange({ start: previewStart, end: previewEnd });
                }
              }}
              onMouseLeave={e => {
                const previewElement = e.currentTarget.querySelector(
                  '.gantt-task-preview-bar'
                ) as HTMLElement;
                if (previewElement) {
                  previewElement.style.opacity = '0';
                }
                if (setHighlightedDateRange) {
                  setHighlightedDateRange(null);
                }
              }}
            >
              <div
                className="gantt-task-preview-bar absolute top-1/2 -translate-y-1/2 h-6 rounded flex items-center justify-center pointer-events-none whitespace-nowrap overflow-hidden transition-opacity duration-100"
                style={{
                  left: '0px',
                  width: '0px', // Will be set dynamically
                  opacity: 0,
                  border: `1.5px dashed ${token.colorPrimary}`,
                  background: token.colorPrimaryBg,
                  color: token.colorPrimary,
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                + {t('task.setTaskDate', 'Set Task Dates')}
              </div>
            </div>
          </div>
        );
      }

      // Use unified timeline calculator for consistent positioning
      let left = 0;
      let width = columnWidth;

      if (timelineCalculator && effectiveStart && effectiveEnd) {
        const position = timelineCalculator.calculateTaskPosition(effectiveStart, effectiveEnd);

        if (position.isValid) {
          left = position.left;
          width = position.width;
        }
      } else {
        // Fallback to percentage-based positioning
        const startOfRange = new Date(dateRange.start);
        startOfRange.setHours(0, 0, 0, 0);

        const startOfTask = new Date(effectiveStart);
        startOfTask.setHours(0, 0, 0, 0);

        const endOfTask = new Date(effectiveEnd);
        endOfTask.setHours(23, 59, 59, 999);

        const totalTimeSpan = dateRange.end.getTime() - dateRange.start.getTime();
        const taskStartOffset = startOfTask.getTime() - startOfRange.getTime();
        const taskEndOffset = endOfTask.getTime() - startOfRange.getTime();

        const totalWidth = columnsCount * columnWidth;
        const startPercent = taskStartOffset / totalTimeSpan;
        const endPercent = taskEndOffset / totalTimeSpan;

        left = Math.max(0, startPercent * totalWidth);
        width = Math.max(columnWidth, (endPercent - startPercent) * totalWidth);
      }

      geomRef.current = { left, width };
      // While dragging, the tooltip reads the day-snapped preview; the bar itself is moved
      // pixel-smoothly via the DOM (see applyDragFrame), not from these dates.
      const shownDates = (isDragging || isResizing) && previewDates ? previewDates : tempDates;
      const showHoverControls = isBarHovered || isCreatingDependency || isDragging || !!isResizing;
      const handlePointerEvents = showHoverControls ? 'auto' : 'none';
      const accentColor = token.colorPrimary;

      return (
        <div
          ref={zoneRef}
          className={`gantt-task-bar-hover-zone${showHoverControls ? ' is-hovered' : ''}`}
          onMouseEnter={() => setIsBarHovered(true)}
          onMouseLeave={() => setIsBarHovered(false)}
          style={{
            position: 'absolute',
            top: '50%',
            left: `${left - HOVER_CONTROL_SLOP}px`,
            width: `${width + HOVER_CONTROL_SLOP * 2}px`,
            height: `${TASK_BAR_HEIGHT_PX + HOVER_CONTROL_SLOP * 2}px`,
            transform: 'translateY(-50%)',
            zIndex: isDragging || isResizing ? 999 : showHoverControls ? 50 : 1,
            ['--gantt-bar-accent' as string]: accentColor,
          }}
        >
          {/* Asana-style dependency connectors — on hover zone so they sit above adjacent rows */}
          <button
            type="button"
            className="gantt-dependency-connector gantt-dependency-connector--start"
            style={{
              opacity: showHoverControls ? 1 : 0,
              pointerEvents: handlePointerEvents,
              top: `${(TASK_BAR_HEIGHT_PX + HOVER_CONTROL_SLOP * 2) / 2 - TASK_BAR_HEIGHT_PX / 2 - 16}px`,
              left: `${HOVER_CONTROL_SLOP - 14}px`,
            }}
            onMouseDown={e => handleDependencyMouseDown(e, 'start_to_finish')}
            title={t('task.startToFinishDependency', 'Start-to-Finish dependency')}
            aria-label={t('task.startToFinishDependency', 'Start-to-Finish dependency')}
          >
            <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" className="gantt-dependency-connector-svg">
              <path
                d="M12 19V9H4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="4" cy="9" r="4" fill="currentColor" />
            </svg>
          </button>

          <button
            type="button"
            className="gantt-dependency-connector gantt-dependency-connector--end"
            style={{
              opacity: showHoverControls ? 1 : 0,
              pointerEvents: handlePointerEvents,
              bottom: `${(TASK_BAR_HEIGHT_PX + HOVER_CONTROL_SLOP * 2) / 2 - TASK_BAR_HEIGHT_PX / 2 - 16}px`,
              right: `${HOVER_CONTROL_SLOP - 14}px`,
            }}
            onMouseDown={e => handleDependencyMouseDown(e, 'finish_to_start')}
            title={t('task.finishToStartDependency', 'Finish-to-Start dependency')}
            aria-label={t('task.finishToStartDependency', 'Finish-to-Start dependency')}
          >
            <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" className="gantt-dependency-connector-svg">
              <path
                d="M16 9V19H24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="24" cy="19" r="4" fill="currentColor" />
            </svg>
          </button>

          <div
            ref={barRef}
            className={`absolute top-1/2 h-6 flex items-stretch text-xs font-medium shadow-sm group gantt-task-bar ${
              showHoverControls ? 'gantt-task-bar--asana-hover' : 'rounded-sm'
            } ${
              isCreatingDependency
                ? 'dependency-creating cursor-crosshair'
                : isDragging
                  ? 'dragging cursor-move'
                  : isResizing
                    ? 'resizing'
                    : 'cursor-grab hover:cursor-grab'
            }`}
            style={{
              left: `${HOVER_CONTROL_SLOP}px`,
              width: `${width}px`,
              backgroundColor: showHoverControls ? token.colorBgContainer : `var(--gantt-bar-fill, ${task.color || '#6c7382'})`,
              color: showHoverControls ? token.colorText : 'var(--gantt-bar-text, #ffffff)',
              border: showHoverControls ? `2px solid ${accentColor}` : undefined,
              opacity: isResizing || isDragging ? 0.8 : 1,
              transform: 'translateY(-50%)',
              boxShadow: isDragging || isResizing ? '0 4px 12px rgba(0,0,0,0.3)' : undefined,
              ['--gantt-bar-accent' as string]: accentColor,
              ...barFillVars,
            }}
            title={t('task.taskTitle', '{{name}} - {{startDate}} to {{endDate}}', {
              name: decodeHtmlEntities(task.name),
              startDate: tempDates.start?.toLocaleDateString() || t('common.noStart', 'No start'),
              endDate: tempDates.end?.toLocaleDateString() || t('common.noEnd', 'No end'),
            }) + taskSignalsSuffix}
          >
          {/* Live date readout shown while dragging/resizing, matching Planner Timeline's drag tooltip */}
          {(isDragging || isResizing) && (
            <div
              style={{
                position: 'absolute',
                bottom: '100%',
                left: '50%',
                transform: 'translateX(-50%)',
                marginBottom: 6,
                padding: '3px 8px',
                borderRadius: 6,
                fontSize: 12,
                fontWeight: 700,
                whiteSpace: 'nowrap',
                pointerEvents: 'none',
                zIndex: 1000,
                background: token.colorBgElevated,
                color: token.colorText,
                boxShadow: token.boxShadowSecondary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              {isResizing === 'left'
                ? shownDates.start?.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
                : isResizing === 'right'
                  ? shownDates.end?.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
                  : `${shownDates.start?.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${shownDates.end?.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`}
            </div>
          )}

          {/* Left resize cap — Asana-style blue end bar with grip lines */}
          <div
            className={`gantt-bar-resize-cap left ${showHoverControls ? 'is-visible' : ''}`}
            style={{ pointerEvents: handlePointerEvents }}
            onPointerDown={e => handleMouseDown(e, 'left')}
            onClick={e => {
              e.stopPropagation();
              e.preventDefault();
            }}
            title={t('task.resizeStartDate', 'Resize start date')}
            role="separator"
            aria-orientation="vertical"
          >
            <span className="gantt-bar-resize-cap-grip" aria-hidden="true">
              <span />
              <span />
            </span>
          </div>

          {/* Fallback edge hit-zone when caps are hidden */}
          {!showHoverControls && (
            <div
              className="gantt-bar-resize-handle left"
              onPointerDown={e => handleMouseDown(e, 'left')}
              onClick={e => {
                e.stopPropagation();
                e.preventDefault();
              }}
              title={t('task.resizeStartDate', 'Resize start date')}
            />
          )}

          {/* Task content area - draggable */}
          <div
            className={`flex-1 flex items-center px-2 min-w-0 h-full ${
              isDragging
                ? 'cursor-move'
                : canCreateTask
                  ? 'cursor-pointer hover:cursor-grab'
                  : 'cursor-pointer'
            }`}
            onPointerDown={canCreateTask ? e => handleMouseDown(e, 'drag') : undefined}
            onMouseEnter={() => {
              // Highlight dates when hovering over task
              if (setHighlightedDateRange && effectiveStart && effectiveEnd) {
                setHighlightedDateRange({ start: effectiveStart, end: effectiveEnd });
              }
            }}
            onMouseLeave={() => {
              // Clear highlighting when mouse leaves task (only if not dragging)
              if (!isDragging && !isResizing && setHighlightedDateRange) {
                setHighlightedDateRange(null);
              }
            }}
            onClick={e => {
              e.stopPropagation();
              // Only trigger click if we haven't actually dragged. `isDragging`/`isResizing`
              // are set true synchronously on mousedown (before we know whether a real drag
              // will happen) and are only cleared ~50ms after mouseup, so gating on them here
              // would block the click on every mousedown+mouseup with no movement at all.
              // hasDraggedRef is the accurate "did the pointer move" signal.
              if (!hasDraggedRef.current && onTaskClick) {
                onTaskClick(task.id);
              }
            }}
            style={{ userSelect: 'none' }}
            title={canCreateTask ? t('task.dragToMove', 'Click to open task details, drag to move') : undefined}
          >
            {/* Task name */}
            <div className="truncate flex-1 select-none flex items-center gap-2">
              {hasSubtasks ? (
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation();
                    handleToggleSubtasks();
                  }}
                  className={`w-5 h-5 inline-flex items-center justify-center rounded transition-transform text-gray-500 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white ${
                    isExpanded ? 'rotate-90' : ''
                  }`}
                  title={isExpanded ? t('task.collapseSubtasks', 'Collapse subtasks') : t('task.expandSubtasks', 'Expand subtasks')}
                  aria-label={isExpanded ? t('task.collapseSubtasks', 'Collapse subtasks') : t('task.expandSubtasks', 'Expand subtasks')}
                >
                  <RightOutlined className="text-[10px] pointer-events-none" />
                </button>
              ) : (
                <div className="w-5 h-5" />
              )}
              <span className="pointer-events-none">{decodeHtmlEntities(task.name)}</span>
            </div>
          </div>

          {/* Progress bar */}
          {task.progress > 0 && (
            <div
              className="absolute top-0 left-0 h-full bg-black bg-opacity-20 rounded pointer-events-none z-10"
              style={{ width: `${task.progress}%` }}
            />
          )}

          {/* Right resize cap */}
          <div
            className={`gantt-bar-resize-cap right ${showHoverControls ? 'is-visible' : ''}`}
            style={{ pointerEvents: handlePointerEvents }}
            onPointerDown={e => handleMouseDown(e, 'right')}
            onClick={e => {
              e.stopPropagation();
              e.preventDefault();
            }}
            title={t('task.resizeEndDate', 'Resize end date')}
            role="separator"
            aria-orientation="vertical"
          >
            <span className="gantt-bar-resize-cap-grip" aria-hidden="true">
              <span />
              <span />
            </span>
          </div>

          {!showHoverControls && (
            <div
              className="gantt-bar-resize-handle right"
              onPointerDown={e => handleMouseDown(e, 'right')}
              onClick={e => {
                e.stopPropagation();
                e.preventDefault();
              }}
              title={t('task.resizeEndDate', 'Resize end date')}
            />
          )}
        </div>
        </div>
      );
    };

    const dependencyLineOverlay =
      isCreatingDependency && dependencyDragStartRef.current && dependencyDragPosition
        ? ReactDOM.createPortal(
            <div className="gantt-dependency-line-overlay">
              <svg className="w-full h-full" viewBox={`0 0 ${window.innerWidth} ${window.innerHeight}`} preserveAspectRatio="none">
                {(() => {
                  const x1 = dependencyDragStartRef.current!.x;
                  const y1 = dependencyDragStartRef.current!.y;
                  const x2 = dependencyDragPosition.x;
                  const y2 = dependencyDragPosition.y;
                  const gapX = Math.abs(x2 - x1);
                  const cpOffset = Math.max(24, gapX * 0.4);
                  const isBackward = x2 < x1;
                  const cp1x = x1 + (isBackward ? -cpOffset : cpOffset);
                  const cp2x = x2 - (isBackward ? -cpOffset : cpOffset);
                  const d = `M ${x1} ${y1} C ${cp1x} ${y1}, ${cp2x} ${y2}, ${x2} ${y2}`;

                  return (
                    <path
                      d={d}
                      stroke={token.colorPrimary}
                      strokeWidth={2}
                      strokeLinecap="round"
                      fill="none"
                      opacity={0.95}
                    />
                  );
                })()}
              </svg>
            </div>,
            document.body
          )
        : null;

    const handleClick = (e: React.MouseEvent) => {
      // For regular tasks without dates, calculate date from click position
      if (
        !isPhase &&
        (!task.start_date || !task.end_date) &&
        calculateDateFromPosition &&
        onTaskDateUpdate
      ) {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const clickedDate = calculateDateFromPosition(x, columnWidth);

        // Set both start and end date based on view mode with 3-cell duration
        const startDate = new Date(clickedDate);
        startDate.setHours(0, 0, 0, 0); // Start of day

        const endDate = addThreeCellSpan(startDate, viewMode);

        setTempDates({ start: startDate, end: endDate });
        onTaskDateUpdate(task.id, startDate, endDate);
      }
      // Removed phase click and task click handlers - no drawer opening
    };

    return (
      <>
        <div
          ref={taskRowRef}
          data-dependency-task-id={task.id}
          className={`h-12 relative border-b border-gray-100 dark:border-gray-700 transition-colors ${
            !isPhase
              ? '' // Removed hover background for tasks
              : '' // Removed cursor pointer for phases
          } ${animationClass} ${dependencyTargetTaskId === task.id && dependencySourceTaskId !== task.id ? 'gantt-dependency-target' : ''}`}
          onClick={handleClick}
          style={(isPhase && !onPhaseClick ? { position: 'relative', zIndex: 1 } : {})}
        >
          {isPhase ? renderPhaseSpan() ?? renderMilestone() : renderTaskBar()}
        </div>
        
      </>
    );
  }
);

TaskBarRow.displayName = 'TaskBarRow';

// Per-section "Add Task" filler row on the timeline side — mirrors Planner > Timeline's
// undated-project placeholder row (TimelineProjectPlaceholderRow in PlannerTimelineView.tsx):
// hovering tracks the mouse and shows a dashed rollover ghost bar spanning a fixed span
// (3 cells, matching this file's own dateless-task hover preview), plus a whole-row tint;
// clicking opens the quick-add name popover for this row's phase/status section.
interface AddTaskTimelineRowProps {
  parentSectionId: string;
  columnWidth: number;
  canCreateTask: boolean;
  calculateDateFromPosition: (x: number, columnWidth: number) => Date;
  setHighlightedDateRange?: (range: { start: Date; end: Date } | null) => void;
  onOpenPopover: (e: React.MouseEvent<HTMLDivElement>, parentSectionId: string) => void;
  animationClass?: string;
}

const AddTaskTimelineRow: React.FC<AddTaskTimelineRowProps> = memo(
  ({
    parentSectionId,
    columnWidth,
    canCreateTask,
    calculateDateFromPosition,
    setHighlightedDateRange,
    onOpenPopover,
    animationClass = '',
  }) => {
    const { t } = useTranslation('gantt');
    const { token } = theme.useToken();
    const [hoverLeft, setHoverLeft] = useState<number | null>(null);
    const isClickable = canCreateTask;

    const handleMouseMove = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const columnIndex = Math.floor(x / columnWidth);
        const previewWidth = 3 * columnWidth;
        let left = columnIndex * columnWidth;
        if (left + previewWidth > rect.width) {
          left = Math.max(0, rect.width - previewWidth);
        }
        setHoverLeft(left);

        if (setHighlightedDateRange) {
          const previewStart = calculateDateFromPosition(left, columnWidth);
          previewStart.setHours(0, 0, 0, 0);
          const previewEnd = addThreeCellSpan(previewStart, 'day');
          setHighlightedDateRange({ start: previewStart, end: previewEnd });
        }
      },
      [columnWidth, calculateDateFromPosition, setHighlightedDateRange]
    );

    const handleMouseLeave = useCallback(() => {
      setHoverLeft(null);
      if (setHighlightedDateRange) {
        setHighlightedDateRange(null);
      }
    }, [setHighlightedDateRange]);

    return (
      <div
        className={`relative border-b border-gray-100 dark:border-gray-700 transition-colors ${animationClass}`}
        style={{
          // Inline height (not the h-12 utility class) to exactly match the inline
          // height:'3rem' used by every other row in this file (Parent Task Row,
          // Subtasks Rows) — guarantees an identical computed value with nothing that
          // could resolve differently between a class and an inline style.
          height: '3rem',
          cursor: isClickable ? 'pointer' : 'default',
          background: isClickable && hoverLeft !== null ? token.colorFillQuaternary : undefined,
        }}
        onMouseMove={isClickable ? handleMouseMove : undefined}
        onMouseLeave={isClickable ? handleMouseLeave : undefined}
        onClick={isClickable ? e => onOpenPopover(e, parentSectionId) : undefined}
      >
        {isClickable && hoverLeft !== null && (
          <div
            style={{
              position: 'absolute',
              left: hoverLeft,
              width: 3 * columnWidth,
              top: '50%',
              transform: 'translateY(-50%)',
              height: 24,
              borderRadius: 4,
              border: `1.5px dashed ${token.colorPrimary}`,
              background: token.colorPrimaryBg,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 12,
              fontWeight: 600,
              color: token.colorPrimary,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              pointerEvents: 'none',
            }}
          >
            + {t('task.addTask', 'Add Task')}
          </div>
        )}
      </div>
    );
  }
);

AddTaskTimelineRow.displayName = 'AddTaskTimelineRow';

// Task Creation Popover Component
const TaskCreationPopover: React.FC<{
  taskPopover: {
    taskName: string;
    date: Date;
    phaseId: string | null;
    isSubtask?: boolean;
    position: { x: number; y: number };
    visible: boolean;
  };
  showUnscheduledTasks: boolean;
  unscheduledTasks: ITask[];
  unscheduledTasksLoading: boolean;
  unscheduledTasksError: string | null;
  onTaskNameChange: (name: string) => void;
  onCreateTask: () => void;
  onCancel: () => void;
  onToggleUnscheduledTasks: () => void;
  onSelectUnscheduledTask: (taskId: string) => void;
}> = ({
  taskPopover,
  showUnscheduledTasks,
  unscheduledTasks,
  unscheduledTasksLoading,
  unscheduledTasksError,
  onTaskNameChange,
  onCreateTask,
  onCancel,
  onToggleUnscheduledTasks,
  onSelectUnscheduledTask,
}) => {
  const { t } = useTranslation('gantt');

  if (!taskPopover.visible) {
    return null;
  }

  return ReactDOM.createPortal(
    <>
      {/* Click outside overlay to close popover */}
      <div className="fixed inset-0 z-[9999] bg-black/5" onClick={onCancel} />

      {/* Popover - the input itself IS the box (no separate padded card wrapper
          around it), so its own border/focus ring fills the full width and height
          of the popover instead of sitting as a smaller control inside a bigger box. */}
      <div
        className="fixed z-[10000]"
        style={{
          left: `${taskPopover.position.x - 100}px`,
          top: `${taskPopover.position.y - 30}px`,
        }}
      >
        <Input
          value={taskPopover.taskName}
          onChange={e => onTaskNameChange(e.target.value)}
          maxLength={250}
          onPressEnter={onCreateTask}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              onCancel();
            }
          }}
          placeholder={
            taskPopover.isSubtask
              ? t('task.writeSubtaskName', 'Write a subtask name')
              : t('task.writeTaskName', 'Write a task name')
          }
          autoFocus
          style={{ width: 220, height: 36, boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)' }}
        />
      </div>
    </>,
    document.body
  );
};

const GanttChart = forwardRef<HTMLDivElement, GanttChartProps>(
  (
    {
      tasks,
      viewMode,
      onScroll,
      onPhaseClick,
      onTaskClick,
      dateRange,
      phases,
      expandedTasks,
      animatingTasks,
      onCreateQuickTask,
      projectId,
      onRefresh,
      onSaveTaskDates,
      onRangeEdgeApproach,
      onTaskDragEnd,
      isAllCollapsed = false,
      onExpandedTasksChange,
    },
    ref
  ) => {
    const { t } = useTranslation('gantt');
    const { token } = theme.useToken();
    const { canCreateTask: hasTaskPermission } = useTaskCreationPermission();
    const authService = useAuthService();
    const canEditRoadmap = canUseFeature(authService.getCurrentSession(), 'gantt_edit');
    const project = useAppSelector(state => state.projectReducer.project);
    const canEditDependencies = canEditRoadmap && !project?.is_guest && project?.task_role_permissions?.edit_tasks !== false;
    const canCreateTask = hasTaskPermission && canEditRoadmap;
    // Get timeline calculator, grouping mode, highlighted date range, and shouldScroll from context
    const contextValue = useGanttContext();
    const { timelineCalculator, groupingMode, setHighlightedDateRange, shouldScroll } = contextValue;
    // Neutral grey for the "No colour" rule and empty fields, from the theme tokens.
    const neutralBarColor = token.colorTextTertiary;
    const projectBarColor = project?.color_code;
    // "No colour" bars take the chart's own background.
    const noneBarColor = token.colorBgContainer;
    const totalWidth = timelineCalculator ? timelineCalculator.getTotalWidth() : 0;
    const { markers: projectDateMarkers } = useProjectDateMarkers();
    // State for popover task creation
    const [taskPopover, setTaskPopover] = useState<{
      taskName: string;
      date: Date;
      phaseId: string | null;
      statusId?: string;
      parentTaskId?: string;
      isSubtask?: boolean;
      position: { x: number; y: number };
      visible: boolean;
    } | null>(null);
    // Tracks dates set on a previously-dateless task/subtask optimistically, the moment
    // the user clicks to set them — mirrors TaskBarRow's own local `tempDates` so the
    // row-level "+ Add Task" rollover ghost (computed from the `tasks` prop, which only
    // catches up after the update mutation round-trips and onRefresh() re-fetches) can
    // treat the row as dated immediately instead of waiting on that round-trip.
    const [pendingTaskDates, setPendingTaskDates] = useState<Map<string, { start: Date; end: Date }>>(
      new Map()
    );
    const [showUnscheduledTasks, setShowUnscheduledTasks] = useState(false);
    const [unscheduledTasks, setUnscheduledTasks] = useState<ITask[]>([]);
    const [unscheduledTasksLoading, setUnscheduledTasksLoading] = useState(false);
    const [unscheduledTasksError, setUnscheduledTasksError] = useState<string | null>(null);
    const [dependencySourceTaskId, setDependencySourceTaskId] = useState<string | null>(null);
    const [dependencyTargetTaskId, setDependencyTargetTaskId] = useState<string | null>(null);
    const [dependencyDragStartPoint, setDependencyDragStartPoint] = useState<{ x: number; y: number } | null>(null);
    const [dependencyDragPosition, setDependencyDragPosition] = useState<{ x: number; y: number } | null>(null);
    const [dependencyDragType, setDependencyDragType] = useState<'finish_to_start' | 'start_to_finish' | null>(null);
    const [isCreatingDependency, setIsCreatingDependency] = useState(false);
    const [dependencyLines, setDependencyLines] = useState<DependencyLineSegment[]>([]);
    const [removedDependencyIds, setRemovedDependencyIds] = useState<Set<string>>(new Set());
    const [hoveredDependencyControl, setHoveredDependencyControl] = useState<HoveredDependencyControl | null>(null);
    const [isDeletingDependency, setIsDeletingDependency] = useState(false);
    const dependencyHoverClearTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const dependencySourceTaskIdRef = useRef<string | null>(null);
    const dependencyTargetTaskIdRef = useRef<string | null>(null);
    const dependencyDragPositionRef = useRef<{ x: number; y: number } | null>(null);
    const taskMap = useMemo(() => buildTaskMap(tasks), [tasks]);
    const chartContainerRef = useRef<HTMLDivElement | null>(null);
    const setChartContainerRef = useCallback(
      (node: HTMLDivElement | null) => {
        chartContainerRef.current = node;
        if (!ref) return;

        if (typeof ref === 'function') {
          ref(node);
        } else {
          (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
        }
      },
      [ref]
    );

    const isMissingDate = useCallback((value: unknown) => {
      if (value === null || value === undefined) {
        return true;
      }
      if (value instanceof Date) {
        return Number.isNaN(value.getTime());
      }
      if (typeof value !== 'string') {
        return false;
      }
      const normalized = value.trim().toLowerCase();
      return (
        normalized === '' ||
        normalized === 'null' ||
        normalized === 'undefined' ||
        normalized === '0000-00-00' ||
        normalized === '0000-00-00t00:00:00' ||
        normalized === '0000-00-00t00:00:00z'
      );
    }, []);

    const getTaskDateValue = useCallback((task: Partial<ITask> & { startDate?: unknown; endDate?: unknown; dueDate?: unknown }, type: 'start' | 'end') => {
      const candidateKeys = type === 'start' ? ['start_date', 'startDate'] : ['end_date', 'dueDate', 'endDate'];
      for (const key of candidateKeys) {
        const value = task[key as keyof typeof task];
        if (value !== undefined && value !== null && value !== '') {
          return value;
        }
      }
      return undefined;
    }, []);

    const fetchUnscheduledTasks = useCallback(async () => {
      if (!projectId) {
        setUnscheduledTasks([]);
        setUnscheduledTasksError('Project is not selected');
        return;
      }

      setUnscheduledTasksLoading(true);
      setUnscheduledTasksError(null);

      try {
        const response = await tasksApiService.getTaskListV3({
          id: projectId,
          field: null,
          order: null,
          search: null,
          statuses: null,
          members: null,
          projects: null,
          isSubtasksInclude: false,
        });

        const allTasks: ITask[] = response.body?.allTasks || [];
        const unscheduled = allTasks.filter(task => {
          const startValue = getTaskDateValue(task as Partial<ITask> & { startDate?: unknown; endDate?: unknown; dueDate?: unknown }, 'start');
          const endValue = getTaskDateValue(task as Partial<ITask> & { startDate?: unknown; endDate?: unknown; dueDate?: unknown }, 'end');
          return isMissingDate(startValue) && isMissingDate(endValue);
        });

        setUnscheduledTasks(unscheduled);
      } catch (error) {
        console.error('Failed to load unscheduled tasks', error);
        setUnscheduledTasksError('Failed to load unscheduled tasks');
      } finally {
        setUnscheduledTasksLoading(false);
      }
    }, [projectId, isMissingDate]);

    useEffect(() => {
      if (showUnscheduledTasks) {
        fetchUnscheduledTasks();
      }
    }, [showUnscheduledTasks, fetchUnscheduledTasks]);

    const handleDependencyDragStart = useCallback(
      (
        sourceTaskId: string,
        type: 'finish_to_start' | 'start_to_finish',
        startPoint: { x: number; y: number }
      ) => {
        dependencySourceTaskIdRef.current = sourceTaskId;
        dependencyTargetTaskIdRef.current = null;
        dependencyDragPositionRef.current = startPoint;
        setDependencySourceTaskId(sourceTaskId);
        setDependencyDragType(type);
        setDependencyDragStartPoint(startPoint);
        setDependencyDragPosition(startPoint);
        setDependencyTargetTaskId(null);
      },
      []
    );

    const handleDependencyDragMove = useCallback((position: { x: number; y: number }) => {
      dependencyDragPositionRef.current = position;
      setDependencyDragPosition(position);

      const element = document.elementFromPoint(position.x, position.y) as HTMLElement | null;
      const rowElement = element?.closest('[data-dependency-task-id]') as HTMLElement | null;
      const targetId = rowElement?.dataset?.dependencyTaskId || null;
      const sourceId = dependencySourceTaskIdRef.current;
      const resolvedTargetId = targetId && targetId !== sourceId ? targetId : null;

      dependencyTargetTaskIdRef.current = resolvedTargetId;
      setDependencyTargetTaskId(resolvedTargetId);
    }, []);

    const validateDependencySelection = useCallback(
      (sourceTaskId: string | null, targetTaskId: string | null) => {
        if (!sourceTaskId || !targetTaskId) {
          return { isValid: false, shouldCreate: false };
        }

        if (sourceTaskId === targetTaskId) {
          return { isValid: false, shouldCreate: false };
        }

        if (wouldCreateCircularDependency(taskMap, sourceTaskId, targetTaskId)) {
          return { isValid: false, shouldCreate: false };
        }

        return { isValid: true, shouldCreate: true };
      },
      [taskMap]
    );

    const handleDependencyDragEnd = useCallback(async () => {
      const sourceTaskId = dependencySourceTaskIdRef.current;
      const targetTaskId = dependencyTargetTaskIdRef.current;
      const lastDragPosition = dependencyDragPositionRef.current;
      let resolvedTargetTaskId = targetTaskId;
      let invalidDependency = false;
      let shouldCreateDependency = false;

      if (sourceTaskId && !resolvedTargetTaskId && lastDragPosition) {
        const element = document.elementFromPoint(lastDragPosition.x, lastDragPosition.y) as HTMLElement | null;
        const rowElement = element?.closest('[data-dependency-task-id]') as HTMLElement | null;
        const rawTargetTaskId = rowElement?.dataset?.dependencyTaskId || null;

        if (rawTargetTaskId) {
          resolvedTargetTaskId = rawTargetTaskId;
        }
      }

      if (sourceTaskId && resolvedTargetTaskId) {
        const validation = validateDependencySelection(sourceTaskId, resolvedTargetTaskId);
        shouldCreateDependency = validation.shouldCreate;
        invalidDependency = !validation.isValid;
      } else if (sourceTaskId && lastDragPosition) {
        const element = document.elementFromPoint(lastDragPosition.x, lastDragPosition.y) as HTMLElement | null;
        const rowElement = element?.closest('[data-dependency-task-id]') as HTMLElement | null;
        const rawTargetTaskId = rowElement?.dataset?.dependencyTaskId || null;

        if (rawTargetTaskId && rawTargetTaskId === sourceTaskId) {
          invalidDependency = true;
        }
      }

      if (invalidDependency) {
        message.error(t('task.circularDependencyError', 'This would create a circular dependency.'));
        dependencySourceTaskIdRef.current = null;
        dependencyTargetTaskIdRef.current = null;
        dependencyDragPositionRef.current = null;
        setDependencySourceTaskId(null);
        setDependencyTargetTaskId(null);
        setDependencyDragType(null);
        setDependencyDragStartPoint(null);
        setDependencyDragPosition(null);
        return;
      }

      if (shouldCreateDependency && sourceTaskId && resolvedTargetTaskId) {
        setIsCreatingDependency(true);
        try {
          const body: ITaskDependency = {
            task_id: sourceTaskId,
            related_task_id: resolvedTargetTaskId,
            dependency_type: IDependencyType.BLOCKED_BY,
          };
          const res = await taskDependenciesApiService.createTaskDependency(body);
          if (res.done) {
            message.success(t('task.dependencyCreatedSuccessfully', 'Dependency created successfully.'));
            if (onRefresh) {
              onRefresh();
            }
          } else {
            console.error('Failed to create dependency:', res);
            message.error(t('task.failedToCreateDependency', 'Failed to create dependency.'));
          }
        } catch (error) {
          console.error('Failed to create dependency:', error);
          message.error(t('task.failedToCreateDependency', 'Failed to create dependency.'));
        } finally {
          setIsCreatingDependency(false);
        }
      }

      dependencySourceTaskIdRef.current = null;
      dependencyTargetTaskIdRef.current = null;
      dependencyDragPositionRef.current = null;
      setDependencySourceTaskId(null);
      setDependencyTargetTaskId(null);
      setDependencyDragType(null);
      setDependencyDragStartPoint(null);
      setDependencyDragPosition(null);
    }, [onRefresh, taskMap, t, validateDependencySelection]);

    // API mutation for updating task dates
    const [updateTaskDates, { isLoading: isUpdatingDates }] = useUpdateTaskDatesMutation();

    const computeDependencyLines = useCallback(() => {
      const chartEl = chartContainerRef.current;
      if (!chartEl) {
        setDependencyLines([]);
        return;
      }

      const containerRect = chartEl.getBoundingClientRect();
      const rows = Array.from(
        chartEl.querySelectorAll<HTMLElement>('[data-dependency-task-id]')
      );
      // Rendered bars only. Tasks inside a collapsed phase / under a collapsed parent / filtered
      // out have no row, so they are resolved to a visible ancestor below instead of dropped.
      const positions = new Map<string, BarGeometry>();

      rows.forEach(row => {
        const taskId = row.dataset.dependencyTaskId;
        if (!taskId) return;

        const barElement = findDependencyAnchor(row);
        if (!barElement) return;

        const barRect = barElement.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        positions.set(taskId, {
          left: barRect.left - containerRect.left,
          right: barRect.right - containerRect.left,
          centerY: barRect.top - containerRect.top + barRect.height / 2,
          rowTop: rowRect.top - containerRect.top,
          rowBottom: rowRect.bottom - containerRect.top,
          isMilestone: barElement.dataset.milestone === 'true',
        });
      });

      // Hierarchy + document order for anchoring hidden tasks.
      const parentOf = new Map<string, string | undefined>();
      const taskById = new Map<string, GanttTask>();
      const orderOf = new Map<string, number>();
      let orderCounter = 0;
      const indexTask = (task: GanttTask, parentId?: string) => {
        if (taskById.has(task.id)) return;
        taskById.set(task.id, task);
        orderOf.set(task.id, orderCounter++);
        if (parentId) parentOf.set(task.id, parentId);
        else {
          // Status / Priority / Phase groupings keep tasks flat and point at their section row.
          const anyTask = task as any;
          const isSection = task.type === 'milestone' || task.is_milestone;
          if (!isSection) {
            if (anyTask.parent_priority !== undefined) {
              const group = tasks.find(
                g => (g.type === 'milestone' || g.is_milestone) && g.priority === anyTask.parent_priority
              );
              if (group) parentOf.set(task.id, group.id);
            } else if (anyTask.parent_status_id !== undefined) {
              parentOf.set(task.id, `status-${anyTask.parent_status_id}`);
            } else if (anyTask.parent_phase_id !== undefined) {
              const phaseId = anyTask.parent_phase_id;
              parentOf.set(task.id, phaseId === null || phaseId === 'null' ? 'phase-unmapped' : `phase-${phaseId}`);
            }
          }
        }
        task.children?.forEach(child => indexTask(child, task.id));
        task.sub_tasks?.forEach(child => indexTask(child, task.id));
      };
      tasks.forEach(task => indexTask(task));

      const isVisible = (id: string) => positions.has(id);

      interface PendingLink {
        id: string;
        sourceTaskId: string;
        targetTaskId: string;
        fromAnchor: string | null;
        toAnchor: string | null;
        hiddenName?: string;
        hiddenOrder?: number;
      }
      const pending: PendingLink[] = [];
      const seenDependencyIds = new Set<string>();

      const getDependenciesForTask = (task: GanttTask) => {
        return (
          task.dependencyRecords?.length
            ? task.dependencyRecords
            : task.dependencies?.map(depId => ({
                id: `${task.id}-${depId}`,
                task_id: task.id,
                related_task_id: depId,
                related_task_name: undefined as string | undefined,
                dependency_type: 'blocked_by' as any,
              })) || []
        );
      };

      taskById.forEach(task => {
        getDependenciesForTask(task).forEach(dep => {
          const dependencyId = dep.id;
          if (!dependencyId || !UUID_REGEX.test(dependencyId)) return;
          if (removedDependencyIds.has(dependencyId) || seenDependencyIds.has(dependencyId)) return;

          // Direction is unchanged: the line starts at the task that owns the record and ends
          // at the task it is blocked by.
          const fromAnchor = resolveVisibleAnchor(task.id, parentOf, isVisible);
          const toAnchor = resolveVisibleAnchor(dep.related_task_id, parentOf, isVisible);
          if (!fromAnchor && !toAnchor) return;
          if (fromAnchor && fromAnchor === toAnchor) return; // both inside one collapsed bar

          seenDependencyIds.add(dependencyId);
          const hiddenId = fromAnchor ? dep.related_task_id : task.id;
          const hiddenTask = taskById.get(hiddenId);
          const link: PendingLink = {
            id: dependencyId,
            sourceTaskId: task.id,
            targetTaskId: dep.related_task_id,
            fromAnchor,
            toAnchor,
          };
          if (!fromAnchor || !toAnchor) {
            link.hiddenName =
              hiddenTask?.name ??
              (fromAnchor ? (dep as any).related_task_name : (dep as any).task_name) ??
              undefined;
            link.hiddenOrder = orderOf.get(hiddenId);
          }
          pending.push(link);
        });
      });

      const lanes = assignLanes(
        pending.map(link => ({
          id: link.id,
          fromId: link.fromAnchor ?? `hidden-from:${link.id}`,
          toId: link.toAnchor ?? `hidden-to:${link.id}`,
          fromCenterY: link.fromAnchor ? positions.get(link.fromAnchor)!.centerY : 0,
          toCenterY: link.toAnchor ? positions.get(link.toAnchor)!.centerY : 0,
        }))
      );

      const segments: DependencyLineSegment[] = [];
      pending.forEach(link => {
        const lane = lanes.get(link.id);
        const options = lane ?? {};
        const fromBar = link.fromAnchor ? positions.get(link.fromAnchor)! : null;
        const toBar = link.toAnchor ? positions.get(link.toAnchor)! : null;
        let route;
        if (fromBar && toBar) {
          route = routeDependency(fromBar, toBar, options);
        } else {
          const visibleEnd = fromBar ? 'from' : 'to';
          const visibleBar = (fromBar ?? toBar)!;
          const visibleId = (link.fromAnchor ?? link.toAnchor)!;
          const direction =
            link.hiddenOrder !== undefined &&
            orderOf.has(visibleId) &&
            link.hiddenOrder < orderOf.get(visibleId)!
              ? 'up'
              : 'down';
          route = routeHiddenStub(visibleBar, visibleEnd, direction, options);
        }
        segments.push({
          dependencyId: link.id,
          sourceTaskId: link.sourceTaskId,
          targetTaskId: link.targetTaskId,
          sourceAnchorId: link.fromAnchor,
          targetAnchorId: link.toAnchor,
          points: route.points,
          arrowPoints: route.arrowPoints,
          mid: polylineMidpoint(route.points),
          hiddenTaskName: link.hiddenName ?? (!fromBar || !toBar ? '' : undefined),
          type: 'finish_to_start',
        });
      });

      setDependencyLines(segments);
    }, [tasks, removedDependencyIds]);

    useLayoutEffect(() => {
      const chartEl = chartContainerRef.current;
      if (!chartEl || !timelineCalculator || totalWidth === 0) {
        setDependencyLines([]);
        return;
      }

      let cancelled = false;
      let pendingRafId: number | null = null;

      const scheduleCompute = () => {
        if (cancelled) return;
        if (pendingRafId !== null) cancelAnimationFrame(pendingRafId);
        pendingRafId = requestAnimationFrame(() => {
          pendingRafId = null;
          if (cancelled) return;
          computeDependencyLines();
          // Second frame catches post-paint layout (container width measure, pxPerDay stretch, slide-in).
          requestAnimationFrame(() => {
            if (!cancelled) computeDependencyLines();
          });
        });
      };

      scheduleCompute();

      const resizeObserver = new ResizeObserver(() => {
        scheduleCompute();
      });
      resizeObserver.observe(chartEl);

      // Watch for style attribute changes on task bars — this fires on every
      // mousemove during drag/resize (TaskBarRow updates its .gantt-task-bar's
      // left/width style via tempDates), so dependency lines track the bar in
      // real-time instead of only updating after the drag ends.
      const mutationObserver = new MutationObserver(mutations => {
        const hasBarStyleChange = mutations.some(m => {
          if (m.type !== 'attributes' || m.attributeName !== 'style') return false;
          const el = m.target as Element;
          return (
            el.classList.contains('gantt-task-bar') ||
            el.classList.contains('gantt-phase-bar') ||
            el.classList.contains('gantt-phase-span') ||
            // The drag loop moves the hover zone (translate/left/width) directly.
            el.classList.contains('gantt-task-bar-hover-zone')
          );
        });
        if (!hasBarStyleChange) return;
        scheduleCompute();
      });
      mutationObserver.observe(chartEl, {
        attributes: true,
        attributeFilter: ['style'],
        subtree: true,
      });

      const handleAnimationEnd = (event: Event) => {
        const target = event.target as HTMLElement;
        if (target.classList?.contains('gantt-task-slide-in')) {
          scheduleCompute();
        }
      };
      chartEl.addEventListener('animationend', handleAnimationEnd);

      return () => {
        cancelled = true;
        resizeObserver.disconnect();
        mutationObserver.disconnect();
        chartEl.removeEventListener('animationend', handleAnimationEnd);
        if (pendingRafId !== null) cancelAnimationFrame(pendingRafId);
      };
    }, [
      computeDependencyLines,
      tasks,
      dateRange,
      viewMode,
      groupingMode,
      expandedTasks,
      removedDependencyIds,
      timelineCalculator,
      totalWidth,
      animatingTasks,
    ]);

    useEffect(() => {
      return () => {
        if (dependencyHoverClearTimeoutRef.current) {
          clearTimeout(dependencyHoverClearTimeoutRef.current);
        }
      };
    }, []);

    const clearHoveredDependencyControl = useCallback(() => {
      if (dependencyHoverClearTimeoutRef.current) {
        clearTimeout(dependencyHoverClearTimeoutRef.current);
        dependencyHoverClearTimeoutRef.current = null;
      }
      setHoveredDependencyControl(null);
    }, []);

    const scheduleClearHoveredDependencyControl = useCallback(() => {
      if (dependencyHoverClearTimeoutRef.current) {
        clearTimeout(dependencyHoverClearTimeoutRef.current);
      }
      dependencyHoverClearTimeoutRef.current = setTimeout(() => {
        setHoveredDependencyControl(null);
        dependencyHoverClearTimeoutRef.current = null;
      }, 120);
    }, []);

    const handleDependencyLineMouseEnter = useCallback(
      (line: DependencyLineSegment, mid: Point) => {
        if (dependencyHoverClearTimeoutRef.current) {
          clearTimeout(dependencyHoverClearTimeoutRef.current);
          dependencyHoverClearTimeoutRef.current = null;
        }
        setHoveredDependencyControl({ line, mid });
      },
      []
    );

    // Hovering a line highlights both connected bars (the visible anchors, so a collapsed
    // phase's summary bar lights up when the link points into it).
    useEffect(() => {
      const chartEl = chartContainerRef.current;
      const line = hoveredDependencyControl?.line;
      if (!chartEl || !line) return;
      const bars: HTMLElement[] = [];
      [line.sourceAnchorId, line.targetAnchorId].forEach(id => {
        if (!id) return;
        const row = chartEl.querySelector<HTMLElement>(
          `[data-dependency-task-id="${CSS.escape(id)}"]`
        );
        const bar = row ? findDependencyAnchor(row) : null;
        if (bar) {
          bar.style.setProperty('--gantt-dep-hover-color', token.colorPrimaryActive);
          bar.classList.add('gantt-dep-hover');
          bars.push(bar);
        }
      });
      return () => bars.forEach(bar => bar.classList.remove('gantt-dep-hover'));
    }, [hoveredDependencyControl, token.colorPrimaryActive]);

    const resolveDependencyId = useCallback(async (line: DependencyLineSegment): Promise<string | null> => {
      if (UUID_REGEX.test(line.dependencyId)) {
        return line.dependencyId;
      }

      try {
        const depsRes = await taskDependenciesApiService.getTaskDependencies(line.sourceTaskId);
        const match = depsRes.body?.find(dep => dep.related_task_id === line.targetTaskId);
        return match?.id ?? null;
      } catch (error) {
        console.error('Failed to resolve dependency id:', error);
        return null;
      }
    }, []);

    const handleRemoveDependency = useCallback(
      async (line: DependencyLineSegment) => {
        setIsDeletingDependency(true);
        try {
          const dependencyId = await resolveDependencyId(line);
          if (!dependencyId) {
            message.error(
              t('task.failedToRemoveDependency', { defaultValue: 'Failed to remove dependency.' })
            );
            return;
          }

          const res = await taskDependenciesApiService.deleteTaskDependency(dependencyId);
          if (res.done) {
            message.success(
              t('task.dependencyRemovedSuccessfully', {
                defaultValue: 'Dependency removed successfully.',
              })
            );
            setRemovedDependencyIds(prev => new Set(prev).add(dependencyId));
            clearHoveredDependencyControl();
            if (onRefresh) {
              onRefresh();
            }
          } else {
            message.error(
              t('task.failedToRemoveDependency', { defaultValue: 'Failed to remove dependency.' })
            );
          }
        } catch (error) {
          console.error('Failed to delete dependency:', error);
          message.error(
            t('task.failedToRemoveDependency', { defaultValue: 'Failed to remove dependency.' })
          );
        } finally {
          setIsDeletingDependency(false);
        }
      },
      [t, onRefresh, clearHoveredDependencyControl, resolveDependencyId]
    );

    const columnsCount = useMemo(() => {
      // Defer to the same timelineCalculator instance the header (GanttTimeline) reads its
      // columns from via getColumns() — that's the single source of truth for how many
      // columns exist, so the grid and header can never end up with a different count.
      if (timelineCalculator) {
        return timelineCalculator.getColumns().length;
      }

      // Default counts if no date range/calculator yet
      switch (viewMode) {
        case 'day':
          return 30;
        case 'week':
          return 12;
        case 'month':
          return 12;
        case 'quarter':
          return 8;
        case 'year':
          return 5;
        default:
          return 12;
      }
    }, [viewMode, timelineCalculator]);

    // Calculate exact date from mouse position within the timeline — delegates to
    // timelineCalculator.pixelPositionToDate(), the same continuous
    // daysSinceRangeStart-times-pxPerDay formula used to position every column and task
    // bar, so a clicked/dragged pixel always maps back to exactly the date that pixel
    // visually sits on regardless of zoom level. The columnWidth parameter is kept only
    // for call-site compatibility (every caller already has it on hand); it's no longer
    // used internally now that the calculator owns pxPerDay itself.
    const calculateDateFromPosition = useCallback(
      (x: number, _columnWidth: number): Date => {
        if (!dateRange) return new Date();
        if (!timelineCalculator) return new Date(dateRange.start);

        const targetDate = timelineCalculator.pixelPositionToDate(x);
        if (isNaN(targetDate.getTime())) {
          return new Date(dateRange.start);
        }
        return targetDate;
      },
      [dateRange, timelineCalculator]
    );

    // totalWidth is derived once above from the shared timelineCalculator instance.
    const effectiveColumnsCount = columnsCount;

    // Representative single column width for features that don't need per-column
    // precision (the 3-cell hover/rollover preview span, drag-snap granularity) — Day/Week
    // columns are genuinely uniform so this is their exact width; Month's columns vary by
    // real day count, so this is an average. Grid lines and task bars never use this — they
    // read each column's own real width, or pxPerDay directly, from timelineCalculator.
    const actualColumnWidth = effectiveColumnsCount > 0 ? totalWidth / effectiveColumnsCount : 0;

    const gridColumns = useMemo(
      () => Array.from({ length: effectiveColumnsCount }).map((_, index) => index),
      [effectiveColumnsCount]
    );

    // Flatten tasks to match the same hierarchy as task list
    // This should be synchronized with the task list component's expand/collapse state
    const flattenedTasks = useMemo(() => {
      const result: Array<
        GanttTask | { id: string; isEmptyRow: boolean; isAddPhaseRow?: boolean; parentSectionId?: string }
      > = [];
      const processedIds = new Set<string>(); // Track processed task IDs to prevent duplicates

      // For Status/Priority/Phase views, tasks are flattened with parent references
      // Build a quick lookup for determining parent section of each task
      const taskParentMap = new Map<string, string>(); // taskId -> parentSectionId
      
      tasks.forEach(task => {
        const taskIsPhase = task.type === 'milestone' || task.is_milestone;
        
        if (!taskIsPhase) {
          // Determine parent section for non-phase tasks
          let parentId = '';
          
          // Priority view: parent_priority contains the priority NAME (e.g., "Critical")
          // Need to find the matching priority section ID (priority-{value})
          if ((task as any).parent_priority !== undefined) {
            // Search through tasks to find the priority group with matching name
            const priorityGroup = tasks.find(
              t => (t.type === 'milestone' || t.is_milestone) && t.priority === (task as any).parent_priority
            );
            if (priorityGroup) {
              parentId = priorityGroup.id; // Will be priority-${value}
            }
          }
          // Status view: parent_status_id is the status ID
          else if ((task as any).parent_status_id !== undefined) {
            parentId = `status-${(task as any).parent_status_id}`;
          }
          // Phase view: parent_phase_id is the phase ID
          else if ((task as any).parent_phase_id !== undefined) {
            const phaseId = (task as any).parent_phase_id;
            if (phaseId === null || phaseId === 'null') {
              parentId = 'phase-unmapped';
            } else {
              parentId = `phase-${phaseId}`;
            }
          }
          
          if (parentId) {
            taskParentMap.set(task.id, parentId);
          }
        }
      });

      const processTask = (task: GanttTask, level: number = 0) => {
        const isPhase = task.type === 'milestone' || task.is_milestone;
        
        // Determine section ID for expand/collapse state checking
        let sectionId = task.id;

        const isExpanded = expandedTasks ? expandedTasks.has(sectionId) : task.expanded !== false;

        // Avoid processing the same task multiple times
        if (processedIds.has(task.id)) {
          return;
        }
        processedIds.add(task.id);

        // For child tasks in Status/Priority/Phase views, check if parent is expanded
        const parentId = taskParentMap.get(task.id);
        if (parentId && expandedTasks && !expandedTasks.has(parentId)) {
          // This is a child task and its parent section is collapsed, skip it
          return;
        }

        // Set the correct level for nested tasks
        const taskWithLevel = { ...task, level };
        result.push(taskWithLevel);

        // Only show children if section is expanded (for phase view with hierarchical children)
        if (isPhase && isExpanded) {
          if (task.children && task.children.length > 0) {
            task.children.forEach(child => processTask(child, level + 1));
          }

          // Add a trailing "Add Task" row at the end of every expanded section, even
          // ones with no tasks yet — matching GanttTaskList.tsx's flattenTasks exactly
          // so the two panels stay aligned.
          const addTaskId = `add-task-${task.id}-timeline`;
          if (!processedIds.has(addTaskId)) {
            processedIds.add(addTaskId);
            result.push({ id: addTaskId, isEmptyRow: true, parentSectionId: task.id });
          }
        }
      };

      tasks.forEach(task => processTask(task, 0));

      // Add the "Add Phase" row at the end
      result.push({ id: 'add-phase-timeline', isEmptyRow: true, isAddPhaseRow: true });

      return result;
    }, [tasks, expandedTasks]);

    // Use flattenedTasks directly since we're using popover instead of inline rows
    const finalTasks = flattenedTasks;

    // Handle timeline click - defined after flattenedTasks. Enabled for Phase, Status,
    // and Priority views alike — clicking empty space anywhere within a section's
    // timeline content (not just the dedicated trailing "Add Task" row) creates a task
    // under that section.
    const handleTimelineClick = useCallback(
      (e: React.MouseEvent, rowIndex: number) => {
        if (!dateRange || !onCreateQuickTask) return;

        if (groupingMode !== 'status' && groupingMode !== 'phase' && groupingMode !== 'priority') {
          return;
        }

        const sectionPrefix =
          groupingMode === 'status' ? 'status-' : groupingMode === 'priority' ? 'priority-' : 'phase-';

        // Get the click position relative to the timeline
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const x = e.clientX - rect.left;

        // Calculate which date was clicked based on column position
        const clickedDate = calculateDateFromPosition(x, actualColumnWidth);

        // Find which section this row belongs to (looking for the nearest section
        // header above with a matching id prefix)
        let sectionId: string | null = null;

        for (let i = rowIndex - 1; i >= 0; i--) {
          const prevTask = flattenedTasks[i];
          if (prevTask && 'id' in prevTask && typeof prevTask.id === 'string' && prevTask.id.startsWith(sectionPrefix)) {
            sectionId = prevTask.id;
            break;
          }
        }

        // Also check if this row itself is a section header
        const currentTask = finalTasks[rowIndex];
        if (currentTask && 'id' in currentTask && typeof currentTask.id === 'string' && currentTask.id.startsWith(sectionPrefix)) {
          sectionId = currentTask.id;
        }

        if (!sectionId) return;

        // If all rows are collapsed, don't allow any interaction (including highlighting)
        if (isAllCollapsed) {
          return;
        }

        // Same 3-cell span as addThreeCellSpan/the hover-preview ghost, so this
        // highlight matches the span handleCreateTask will actually create.
        const highlightStart = new Date(clickedDate);
        highlightStart.setHours(0, 0, 0, 0);

        const highlightEnd = addThreeCellSpan(highlightStart, viewMode);

        // Set highlighted date range in context
        const { setHighlightedDateRange } = contextValue;
        if (setHighlightedDateRange) {
          setHighlightedDateRange({ start: highlightStart, end: highlightEnd });
        }

        // Get the click position relative to the viewport for popover positioning
        const clickX = e.clientX;
        const clickY = e.clientY;

        const isStatusSection = groupingMode === 'status';
        const isUnmappedPhase = sectionId === 'phase-unmapped';
        const phaseId = isUnmappedPhase ? null : sectionId.replace('phase-', '');

        const newPopoverState: typeof taskPopover = {
          taskName: '',
          date: clickedDate,
          phaseId: isStatusSection ? null : phaseId,
          ...(isStatusSection ? { statusId: sectionId } : {}),
          position: { x: clickX, y: clickY },
          visible: true,
        };
        setTaskPopover(newPopoverState);
      },
      [dateRange, onCreateQuickTask, flattenedTasks, finalTasks, calculateDateFromPosition, actualColumnWidth, groupingMode, contextValue, isAllCollapsed, viewMode]
    );

    // Click handler for the dedicated per-section "Add Task" filler row (works across
    // every grouping mode — Phase, Status, and Priority — unlike handleTimelineClick
    // above which is a narrower click-anywhere-in-content variant) — opens the same
    // floating name-input popover, pinned at the clicked position, with the
    // phase/status/priority id derived from the section this row belongs to.
    const handleAddTaskRowClick = useCallback(
      (e: React.MouseEvent<HTMLDivElement>, parentSectionId: string) => {
        if (!dateRange || !onCreateQuickTask || !canCreateTask) return;

        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const clickedDate = calculateDateFromPosition(x, actualColumnWidth);

        const highlightStart = new Date(clickedDate);
        highlightStart.setHours(0, 0, 0, 0);
        // Same 3-cell span as addThreeCellSpan/the hover-preview ghost.
        const highlightEnd = addThreeCellSpan(highlightStart, viewMode);

        const { setHighlightedDateRange: setHighlight } = contextValue;
        if (setHighlight) {
          setHighlight({ start: highlightStart, end: highlightEnd });
        }

        const isStatusSection = parentSectionId.startsWith('status-');
        const isUnmappedPhase = parentSectionId === 'phase-unmapped';
        const phaseId = isUnmappedPhase ? null : parentSectionId.replace('phase-', '');

        setTaskPopover({
          taskName: '',
          date: clickedDate,
          phaseId: isStatusSection ? null : phaseId,
          ...(isStatusSection ? { statusId: parentSectionId } : {}),
          position: { x: e.clientX, y: e.clientY },
          visible: true,
        });
      },
      [dateRange, onCreateQuickTask, canCreateTask, calculateDateFromPosition, actualColumnWidth, contextValue, viewMode]
    );

    // Click handler for the rollover shown on an expanded task's subtask rows — creates
    // a sibling subtask under the same parent task (parentTaskId), instead of a top-level
    // task under a phase/status/priority section. Opens the identical name-input popover,
    // just flagged isSubtask so it shows "subtask" copy and forwards parentTaskId through.
    const handleAddSubtaskRowClick = useCallback(
      (e: React.MouseEvent<HTMLDivElement>, parentTaskId: string) => {
        if (!dateRange || !onCreateQuickTask || !canCreateTask) return;

        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const clickedDate = calculateDateFromPosition(x, actualColumnWidth);

        const highlightStart = new Date(clickedDate);
        highlightStart.setHours(0, 0, 0, 0);
        // Same 3-cell span as addThreeCellSpan/the hover-preview ghost.
        const highlightEnd = addThreeCellSpan(highlightStart, viewMode);

        const { setHighlightedDateRange: setHighlight } = contextValue;
        if (setHighlight) {
          setHighlight({ start: highlightStart, end: highlightEnd });
        }

        setTaskPopover({
          taskName: '',
          date: clickedDate,
          phaseId: null,
          parentTaskId,
          isSubtask: true,
          position: { x: e.clientX, y: e.clientY },
          visible: true,
        });
      },
      [dateRange, onCreateQuickTask, canCreateTask, calculateDateFromPosition, actualColumnWidth, contextValue, viewMode]
    );

    // Handle task creation
    const handleCreateTask = useCallback(() => {
      if (taskPopover && onCreateQuickTask && taskPopover.taskName.trim()) {
        // Same 3-cell span as the hover-preview ghost that led to this popover (see
        // addThreeCellSpan) — this used to hardcode its own +4/5-day span here, out of
        // sync with the 3-day ghost the user actually saw and clicked on.
        const startDate = new Date(taskPopover.date);
        startDate.setHours(0, 0, 0, 0);

        const endDate = addThreeCellSpan(startDate, viewMode);

        // For Status view, pass statusId as phaseId (the API will handle it appropriately)
        const parentId = taskPopover.statusId || taskPopover.phaseId;
        
        onCreateQuickTask(
          taskPopover.taskName.trim(),
          parentId || undefined,
          startDate,
          endDate,
          taskPopover.parentTaskId
        );
        setTaskPopover(null);
        setShowUnscheduledTasks(false);
        
        // Clear highlighted date range
        const { setHighlightedDateRange } = contextValue;
        if (setHighlightedDateRange) {
          setHighlightedDateRange(null);
        }
      }
    }, [taskPopover, onCreateQuickTask, contextValue, viewMode]);

    // Handle cancel
    const handleCancel = useCallback(() => {
      setTaskPopover(null);
      setShowUnscheduledTasks(false);
      
      // Clear highlighted date range
      const { setHighlightedDateRange } = contextValue;
      if (setHighlightedDateRange) {
        setHighlightedDateRange(null);
      }
    }, [contextValue]);

    const handleToggleUnscheduledTasks = useCallback(() => {
      setShowUnscheduledTasks(prev => !prev);
    }, []);

    const handleSelectUnscheduledTask = useCallback(
      async (taskId: string) => {
        const selectedTask = unscheduledTasks.find(task => task.id === taskId);

        if (!selectedTask) {
          message.error(t('task.unscheduledTaskNotFound', 'Unable to find the selected task.'));
          setTaskPopover(null);
          setShowUnscheduledTasks(false);
          return;
        }

        const startDate = new Date();
        startDate.setHours(0, 0, 0, 0);

        const endDate = new Date(startDate);
        endDate.setDate(endDate.getDate() + 4);
        endDate.setHours(23, 59, 59, 999);

        try {
          await updateTaskDates({
            task_id: taskId,
            start_date: formatDateLocal(startDate),
            end_date: formatDateLocal(endDate),
          }).unwrap();

          message.success(
            t('task.taskAddedToRoadmap', 'Task added to the roadmap for the next 5 days.')
          );

          if (onRefresh) {
            setTimeout(() => {
              onRefresh();
            }, 100);
          }
        } catch (error) {
          console.error('Failed to add unscheduled task to roadmap', error);
          message.error(t('task.failedToAddTaskToRoadmap', 'Failed to add the task to the roadmap.'));
        }

        setTaskPopover(null);
        setShowUnscheduledTasks(false);
      },
      [unscheduledTasks, updateTaskDates, onRefresh, t]
    );

    // Handle task date update
    const handleTaskDateUpdate = useCallback(
      async (taskId: string, startDate: Date | null, endDate: Date | null) => {
        // Find the task to check if it's a phase
        const task = finalTasks.find(t => 'id' in t && t.id === taskId);
        if (task && 'type' in task && (task.type === 'milestone' || task.is_milestone)) {
          // Don't allow date updates for phases via this method
          console.warn('Attempted to update phase dates via task update method');
          return;
        }

        // Record the new dates as pending immediately (before the round-trip below),
        // matching TaskBarRow's own optimistic `tempDates` — so a row that just went
        // from dateless to dated re-enables its "+ Add Task" rollover ghost right away
        // instead of waiting for the mutation + onRefresh() to catch up the `tasks` prop.
        // When both dates are null (clearing), remove any pending entry so the bar
        // reverts to dateless immediately.
        setPendingTaskDates(prev => {
          const next = new Map(prev);
          if (startDate && endDate) {
            next.set(taskId, { start: startDate, end: endDate });
          } else {
            next.delete(taskId);
          }
          return next;
        });

        try {
          if (onSaveTaskDates) {
            await onSaveTaskDates(taskId, startDate, endDate);
          } else {
            await updateTaskDates({
              task_id: taskId,
              start_date: startDate ? formatDateLocal(startDate) : null,
              end_date: endDate ? formatDateLocal(endDate) : null,
            }).unwrap();
          }

          if (startDate && endDate) {
            message.success(t('task.datesUpdatedSuccessfully', 'Task dates updated successfully'));
          }
        } catch (error) {
          console.error('Failed to update task dates:', error);
          message.error(t('task.failedToUpdateDates', 'Failed to update task dates'));
          // The saver has already restored the previous dates in the roadmap data.
          setPendingTaskDates(prev => {
            const next = new Map(prev);
            next.delete(taskId);
            return next;
          });
        }
      },
      [updateTaskDates, onSaveTaskDates, finalTasks, t]
    );

    return (
      <>
        <div
          ref={ref}
          className={`flex-1 relative overflow-y-auto ${
            shouldScroll ? 'overflow-x-auto' : 'overflow-x-hidden'
          } gantt-chart-scroll`}
          style={{ backgroundColor: token.colorBgContainer }}
          onScroll={onScroll}
          onClick={() => clearHoveredDependencyControl()}
        >
          <div
            ref={setChartContainerRef}
            className="relative"
            style={{
              width: `${totalWidth}px`,
              minHeight: '100%',
              minWidth: shouldScroll ? 'auto' : '100%',
            }}
          >
            <TaskColorRuleSync projectId={projectId} />
            <div
              className="absolute top-0 left-0 bottom-0 flex pointer-events-none"
              style={{ width: `${totalWidth}px` }}
            >
              {/* Grid columns for timeline — each uses its own real width from
                  timelineCalculator (uniform for Day/Week's day-ticks, variable per real
                  month for Month), the same column list the header renders from, so the
                  grid can never drift out of alignment with it. */}
              {gridColumns.map(index => {
                const column = timelineCalculator ? timelineCalculator.getColumn(index) : null;
                const columnWidth = column ? column.width : actualColumnWidth;

                // Check if this column represents today, and (in Day/Week view) a real weekend
                let isToday = false;
                let isWeekend = false;
                if (column) {
                  const columnDate = new Date(column.date);
                  columnDate.setHours(0, 0, 0, 0);
                  const columnEndDate = new Date(column.endDate);
                  columnEndDate.setHours(23, 59, 59, 999);
                  const today = new Date();
                  today.setHours(0, 0, 0, 0);
                  isToday = today.getTime() >= columnDate.getTime() && today.getTime() <= columnEndDate.getTime();
                  if (viewMode === 'day' || viewMode === 'week') {
                    const day = columnDate.getDay();
                    isWeekend = day === 0 || day === 6;
                  }
                }
                const isDayTick = viewMode === 'day' || viewMode === 'week';
                const highlight: 'today' | 'weekend' | 'alt' | null = isToday
                  ? 'today'
                  : isWeekend
                    ? 'weekend'
                    : !isDayTick && index % 2 === 1
                      ? 'alt'
                      : null;
                return (
                  <GridColumn
                    key={`grid-col-${index}`}
                    index={index}
                    columnWidth={columnWidth}
                    highlight={highlight}
                  />
                );
              })}
            </div>
            {/* Project start / end lines: after the grid so they paint over it, before the
                z-10 rows and z-11 dependency overlay so bars and arrows paint over them. */}
            <ProjectDateMarkerLines markers={projectDateMarkers} />
            <div className="relative z-10">
              {finalTasks.map((item, index) => {
                if ('isEmptyRow' in item && item.isEmptyRow) {
                  // Check if this is the Add Phase row
                  if ('isAddPhaseRow' in item && item.isAddPhaseRow) {
                    return (
                      <div
                        key={item.id}
                        className="border-b border-gray-100 dark:border-gray-700"
                        style={{ height: '3rem' }}
                      />
                    );
                  }

                  // Regular add-task row - determine animation classes
                  const parentSectionId =
                    (item as any).parentSectionId ||
                    item.id.replace('add-task-', '').replace('-timeline', '');
                  const shouldAnimate = animatingTasks ? animatingTasks.has(parentSectionId) : false;
                  const staggerIndex = Math.min((index - 1) % 5, 4);
                  const animationClass = shouldAnimate
                    ? `gantt-task-slide-in gantt-task-stagger-${staggerIndex + 1}`
                    : '';

                  return (
                    <AddTaskTimelineRow
                      key={item.id}
                      parentSectionId={parentSectionId}
                      columnWidth={actualColumnWidth}
                      canCreateTask={canCreateTask}
                      calculateDateFromPosition={calculateDateFromPosition}
                      setHighlightedDateRange={contextValue.setHighlightedDateRange}
                      onOpenPopover={handleAddTaskRowClick}
                      animationClass={animationClass}
                    />
                  );
                }

                const task = item as GanttTask;
                const isPhase = task.type === 'milestone' || task.is_milestone;
                const subtasks = task.children ?? task.sub_tasks ?? [];
                const hasSubtasks = subtasks.length > 0;
                // Collapsed by default: a task's own id (and a phase's) must be explicitly present
    // in expandedTasks to be considered expanded — never assume expanded when the set
    // itself happens to be missing, so subtasks never show open on first render.
    const isExpanded = expandedTasks ? expandedTasks.has(task.id) : false;

                // Determine if this task should have animation classes
                let parentPhaseId = '';
                if (isPhase) {
                  parentPhaseId =
                    task.id === 'phase-unmapped'
                      ? 'unmapped'
                      : task.phase_id || task.id.replace('phase-', '');
                } else {
                  parentPhaseId = task.phase_id || '';
                }

                const shouldAnimate =
                  !isPhase && animatingTasks ? animatingTasks.has(parentPhaseId) : false;
                const staggerIndex = Math.min((index - 1) % 5, 4);
                const animationClass = shouldAnimate
                  ? `gantt-task-slide-in gantt-task-stagger-${staggerIndex + 1}`
                  : '';

                // Rollover "add task" ghost preview shown on hover for every row in this
                // section — including rows that already have their own timeline bar, not
                // just empty ones. It renders beneath the bar (lower z-index) so it's only
                // ever visible in the row's empty space, never overlapping the real bar.
                // Gated on the row's own task already having dates: a dateless task has no
                // bar to protect, so without this check the ghost would cover the whole row
                // and fight with that task's own "click timeline to add dates" placeholder
                // (rendered by TaskBarRow itself) instead of deferring to it. Falls back to
                // pendingTaskDates (set synchronously on click, before the update mutation
                // round-trips) so the ghost reappears immediately once a bar is created,
                // rather than waiting on the `tasks` prop to catch up via onRefresh().
                const pendingDates = pendingTaskDates.get(task.id);
                const effectiveTaskStart = task.start_date ?? pendingDates?.start ?? null;
                const effectiveTaskEnd = task.end_date ?? pendingDates?.end ?? null;
                const hasOwnDates = isPhase || (!!effectiveTaskStart && !!effectiveTaskEnd);
                const showCreateOverlay =
                  (groupingMode === 'phase' || groupingMode === 'status' || groupingMode === 'priority') &&
                  canCreateTask &&
                  hasOwnDates;

                // This row's own bar occupies [left, right] in pixels — the ghost/click-to-add
                // must never appear or fire on top of it, only in the row's empty space.
                // Phase/section header rows never render a bar (renderMilestone bails out for
                // them), so barRange stays null there and the whole row is treated as empty.
                let barRange: { left: number; right: number } | null = null;
                if (!isPhase && timelineCalculator && effectiveTaskStart && effectiveTaskEnd) {
                  const position = timelineCalculator.calculateTaskPosition(effectiveTaskStart, effectiveTaskEnd);
                  if (position?.isValid) {
                    barRange = { left: position.left, right: position.left + position.width };
                  }
                }

                const computeGhostRange = (clientX: number, rect: DOMRect) => {
                  const x = clientX - rect.left;
                  const columnIndex = Math.floor(x / actualColumnWidth);
                  const previewWidth = 3 * actualColumnWidth;
                  let left = columnIndex * actualColumnWidth;
                  if (left + previewWidth > rect.width) {
                    left = Math.max(0, rect.width - previewWidth);
                  }
                  return { left, right: left + previewWidth };
                };

                const overlapsBar = (range: { left: number; right: number }) =>
                  !!barRange && range.left < barRange.right && range.right > barRange.left;

                const handleRowHoverMove = (e: React.MouseEvent<HTMLDivElement>) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const range = computeGhostRange(e.clientX, rect);
                  const ghost = e.currentTarget.querySelector('.gantt-row-create-ghost') as HTMLElement | null;

                  if (overlapsBar(range)) {
                    if (ghost) ghost.style.opacity = '0';
                    if (setHighlightedDateRange) setHighlightedDateRange(null);
                    return;
                  }

                  if (ghost) {
                    ghost.style.left = `${range.left}px`;
                    ghost.style.width = `${range.right - range.left}px`;
                    ghost.style.opacity = '1';
                  }

                  const previewStart = calculateDateFromPosition(range.left, actualColumnWidth);
                  previewStart.setHours(0, 0, 0, 0);
                  const previewEnd = addThreeCellSpan(previewStart, viewMode);
                  if (setHighlightedDateRange) setHighlightedDateRange({ start: previewStart, end: previewEnd });
                };

                const handleRowHoverLeave = (e: React.MouseEvent<HTMLDivElement>) => {
                  const ghost = e.currentTarget.querySelector('.gantt-row-create-ghost') as HTMLElement | null;
                  if (ghost) {
                    ghost.style.opacity = '0';
                  }
                  if (setHighlightedDateRange) setHighlightedDateRange(null);
                };

                const handleRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
                  // Swallow the click that trails a real drag/resize drop - see the
                  // 'gantt-just-dragged' comment in TaskBarRow's handleMouseUp for why this
                  // can't just be a hasDraggedRef check (that ref lives on the bar, not here).
                  if (document.body.classList.contains('gantt-just-dragged')) {
                    return;
                  }
                  if (barRange) {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const range = computeGhostRange(e.clientX, rect);
                    if (overlapsBar(range)) return;
                  }
                  handleTimelineClick(e, index);
                };

                return (
                  <div key={item.id}>
                    {/* Parent Task Row — border-bottom hidden while an expanded phase row
                        blends into its first child, matching GanttTaskList.tsx's TaskRow
                        (`isExpanded && isPhase ? 'border-b-0' : ''`) exactly. */}
                    <div
                      key={item.id}
                      className={`gantt-timeline-task-row relative transition-colors border-b border-gray-100 dark:border-gray-700 ${
                        isPhase && isExpanded ? 'border-b-0' : ''
                      } ${isPhase ? 'cursor-pointer' : ''} ${animationClass}`}
                      onClick={showCreateOverlay ? handleRowClick : undefined}
                      onMouseMove={showCreateOverlay ? handleRowHoverMove : undefined}
                      onMouseLeave={showCreateOverlay ? handleRowHoverLeave : undefined}
                      style={{
                        height: '3rem',
                        zIndex: 10,
                        cursor: showCreateOverlay ? 'pointer' : undefined,
                      }}
                    >
                      {showCreateOverlay && (
                        <div
                          className="gantt-row-create-ghost absolute top-1/2 -translate-y-1/2 h-6 rounded flex items-center justify-center pointer-events-none whitespace-nowrap overflow-hidden"
                          style={{
                            left: 0,
                            width: 0,
                            opacity: 0,
                            border: `1.5px dashed ${token.colorPrimary}`,
                            background: token.colorPrimaryBg,
                            color: token.colorPrimary,
                            fontSize: 12,
                            fontWeight: 600,
                            transition: 'opacity 0.1s ease',
                            zIndex: 0,
                          }}
                        >
                          + {t('task.addTask', 'Add Task')}
                        </div>
                      )}
                      <div style={{ position: 'absolute', inset: 0, zIndex: 1 }}>
                        <TaskBarRow
                          task={task}
                          projectColor={projectBarColor}
                          neutralColor={neutralBarColor}
                          noneColor={noneBarColor}
                          viewMode={viewMode}
                          columnWidth={actualColumnWidth}
                          columnsCount={effectiveColumnsCount}
                          dateRange={dateRange}
                          animationClass=""
                          onPhaseClick={isPhase ? onPhaseClick : undefined}
                          onTaskClick={!isPhase ? onTaskClick : undefined}
                          onTaskDateUpdate={canCreateTask ? handleTaskDateUpdate : undefined}
                          calculateDateFromPosition={calculateDateFromPosition}
                          timelineCalculator={timelineCalculator}
                          groupingMode={groupingMode}
                          setHighlightedDateRange={setHighlightedDateRange}
                          canCreateTask={canCreateTask}
                          onDependencyDragStart={canCreateTask ? handleDependencyDragStart : undefined}
                          onDependencyDragMove={canCreateTask ? handleDependencyDragMove : undefined}
                          onDependencyDragEnd={canCreateTask ? handleDependencyDragEnd : undefined}
                          dependencySourceTaskId={dependencySourceTaskId}
                          dependencyTargetTaskId={dependencyTargetTaskId}
                          expandedTasks={expandedTasks}
                          onExpandedTasksChange={onExpandedTasksChange}
                          onRangeEdgeApproach={canCreateTask ? onRangeEdgeApproach : undefined}
                          onTaskDragEnd={onTaskDragEnd}
                        />
                      </div>
                    </div>

                    {/* Subtasks Rows — each gets the same hover rollover as a top-level
                        task row, except it creates a sibling subtask under this same
                        parent task (task.id) rather than a top-level task, and its
                        ghost reads "Add Subtask". */}
                    {!isPhase && hasSubtasks && isExpanded && (
                      <>
                        {subtasks.map((subtask: GanttTask) => {
                          // See pendingTaskDates above — same optimistic fallback so a
                          // just-dated subtask's row re-enables its ghost immediately.
                          const pendingSubtaskDates = pendingTaskDates.get(subtask.id);
                          const effectiveSubtaskStart =
                            subtask.start_date ?? pendingSubtaskDates?.start ?? null;
                          const effectiveSubtaskEnd =
                            subtask.end_date ?? pendingSubtaskDates?.end ?? null;
                          const showSubtaskCreateOverlay =
                            (groupingMode === 'phase' ||
                              groupingMode === 'status' ||
                              groupingMode === 'priority') &&
                            canCreateTask &&
                            !!effectiveSubtaskStart &&
                            !!effectiveSubtaskEnd;

                          let subtaskBarRange: { left: number; right: number } | null = null;
                          if (timelineCalculator && effectiveSubtaskStart && effectiveSubtaskEnd) {
                            const position = timelineCalculator.calculateTaskPosition(
                              effectiveSubtaskStart,
                              effectiveSubtaskEnd
                            );
                            if (position?.isValid) {
                              subtaskBarRange = {
                                left: position.left,
                                right: position.left + position.width,
                              };
                            }
                          }

                          const computeSubtaskGhostRange = (clientX: number, rect: DOMRect) => {
                            const x = clientX - rect.left;
                            const columnIndex = Math.floor(x / actualColumnWidth);
                            const previewWidth = 3 * actualColumnWidth;
                            let left = columnIndex * actualColumnWidth;
                            if (left + previewWidth > rect.width) {
                              left = Math.max(0, rect.width - previewWidth);
                            }
                            return { left, right: left + previewWidth };
                          };

                          const subtaskOverlapsBar = (range: { left: number; right: number }) =>
                            !!subtaskBarRange &&
                            range.left < subtaskBarRange.right &&
                            range.right > subtaskBarRange.left;

                          const handleSubtaskRowHoverMove = (e: React.MouseEvent<HTMLDivElement>) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            const range = computeSubtaskGhostRange(e.clientX, rect);
                            const ghost = e.currentTarget.querySelector(
                              '.gantt-row-create-ghost'
                            ) as HTMLElement | null;

                            if (subtaskOverlapsBar(range)) {
                              if (ghost) ghost.style.opacity = '0';
                              if (setHighlightedDateRange) setHighlightedDateRange(null);
                              return;
                            }

                            if (ghost) {
                              ghost.style.left = `${range.left}px`;
                              ghost.style.width = `${range.right - range.left}px`;
                              ghost.style.opacity = '1';
                            }

                            const previewStart = calculateDateFromPosition(range.left, actualColumnWidth);
                            previewStart.setHours(0, 0, 0, 0);
                            const previewEnd = addThreeCellSpan(previewStart, viewMode);
                            if (setHighlightedDateRange) setHighlightedDateRange({ start: previewStart, end: previewEnd });
                          };

                          const handleSubtaskRowHoverLeave = (e: React.MouseEvent<HTMLDivElement>) => {
                            const ghost = e.currentTarget.querySelector(
                              '.gantt-row-create-ghost'
                            ) as HTMLElement | null;
                            if (ghost) ghost.style.opacity = '0';
                            if (setHighlightedDateRange) setHighlightedDateRange(null);
                          };

                          const handleSubtaskRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
                            if (subtaskBarRange) {
                              const rect = e.currentTarget.getBoundingClientRect();
                              const range = computeSubtaskGhostRange(e.clientX, rect);
                              if (subtaskOverlapsBar(range)) return;
                            }
                            handleAddSubtaskRowClick(e, task.id);
                          };

                          return (
                            <div
                              key={`subtask-${subtask.id}`}
                              className="relative transition-colors border-b border-gray-100 dark:border-gray-700"
                              onClick={showSubtaskCreateOverlay ? handleSubtaskRowClick : undefined}
                              onMouseMove={showSubtaskCreateOverlay ? handleSubtaskRowHoverMove : undefined}
                              onMouseLeave={showSubtaskCreateOverlay ? handleSubtaskRowHoverLeave : undefined}
                              style={{
                                height: '3rem',
                                zIndex: 9,
                                marginLeft: '20px',
                                opacity: 0.85,
                                cursor: showSubtaskCreateOverlay ? 'pointer' : undefined,
                              }}
                            >
                              {showSubtaskCreateOverlay && (
                                <div
                                  className="gantt-row-create-ghost absolute top-1/2 -translate-y-1/2 h-6 rounded flex items-center justify-center pointer-events-none whitespace-nowrap overflow-hidden"
                                  style={{
                                    left: 0,
                                    width: 0,
                                    opacity: 0,
                                    border: `1.5px dashed ${token.colorPrimary}`,
                                    background: token.colorPrimaryBg,
                                    color: token.colorPrimary,
                                    fontSize: 12,
                                    fontWeight: 600,
                                    transition: 'opacity 0.1s ease',
                                    zIndex: 0,
                                  }}
                                >
                                  + {t('task.addSubtask', 'Add Subtask')}
                                </div>
                              )}
                              <div style={{ position: 'absolute', inset: 0, zIndex: 1 }}>
                                <TaskBarRow
                                  task={subtask}
                                  projectColor={projectBarColor}
                                  neutralColor={neutralBarColor}
                                  noneColor={noneBarColor}
                                  viewMode={viewMode}
                                  columnWidth={actualColumnWidth}
                                  columnsCount={effectiveColumnsCount}
                                  dateRange={dateRange}
                                  animationClass=""
                                  onPhaseClick={undefined}
                                  onTaskClick={onTaskClick}
                                  onTaskDateUpdate={canCreateTask ? handleTaskDateUpdate : undefined}
                                  calculateDateFromPosition={calculateDateFromPosition}
                                  timelineCalculator={timelineCalculator}
                                  setHighlightedDateRange={setHighlightedDateRange}
                                  canCreateTask={canCreateTask}
                                  onDependencyDragStart={canCreateTask ? handleDependencyDragStart : undefined}
                                  onDependencyDragMove={canCreateTask ? handleDependencyDragMove : undefined}
                                  onDependencyDragEnd={canCreateTask ? handleDependencyDragEnd : undefined}
                                  dependencySourceTaskId={dependencySourceTaskId}
                                  dependencyTargetTaskId={dependencyTargetTaskId}
                                  expandedTasks={expandedTasks}
                                  onExpandedTasksChange={onExpandedTasksChange}
                                  onRangeEdgeApproach={canCreateTask ? onRangeEdgeApproach : undefined}
                                  onTaskDragEnd={onTaskDragEnd}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </>
                    )}
                  </div>
                );
              })}
              {finalTasks.length === 0 && (
                <div className="flex items-center justify-center h-64 text-gray-400 dark:text-gray-500">
                  No tasks to display
                </div>
              )}
            </div>
            {/* Dependency layers. The visible lines (z 9) sit BELOW the z-10 task rows, so a
                crossing goes behind a bar and never covers its text. Rows swallow pointer
                events, so a second transparent layer (z 11) carries the >=12px hit paths for
                hover / click / delete. Both are pointer-events:none except the hit strokes. */}
            <div className="gantt-dependency-lines-visual" aria-hidden="true">
              <svg width="100%" height="100%" preserveAspectRatio="none" style={{ overflow: 'visible' }}>
                {dependencyLines.map(line => {
                  const isHovered = hoveredDependencyControl?.line.dependencyId === line.dependencyId;
                  const strokeColor = isHovered ? token.colorPrimaryActive : token.colorPrimary;
                  return (
                    <g key={`dependency-visual-${line.dependencyId}`} className="gantt-dependency-line-visual">
                      <path
                        d={pointsToPath(line.points)}
                        stroke={strokeColor}
                        strokeWidth={isHovered ? 2 : 1.5}
                        fill="none"
                        strokeLinecap="butt"
                        strokeLinejoin="miter"
                        strokeDasharray={line.hiddenTaskName !== undefined ? '4 3' : undefined}
                        opacity={isHovered ? 1 : 0.9}
                        className="gantt-dependency-line-path"
                      />
                      {line.arrowPoints.length > 0 && (
                        <path
                          d={`${pointsToPath(line.arrowPoints)} Z`}
                          fill={strokeColor}
                          stroke={strokeColor}
                          strokeWidth={0.5}
                          strokeLinejoin="miter"
                        />
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
            <div className="gantt-dependency-lines-overlay">
              <svg width="100%" height="100%" preserveAspectRatio="none" style={{ overflow: 'visible' }}>
                {dependencyLines.map(line => (
                  <g
                    key={`dependency-line-${line.dependencyId}`}
                    className="gantt-dependency-line-group"
                    onMouseEnter={() => handleDependencyLineMouseEnter(line, line.mid)}
                    onMouseLeave={scheduleClearHoveredDependencyControl}
                  >
                    {line.hiddenTaskName !== undefined && (
                      <title>
                        {t('task.dependencyHiddenTask', {
                          defaultValue: 'Linked to a task that is not shown: {{name}}',
                          name: line.hiddenTaskName || t('task.unknownTask', { defaultValue: 'unknown task' }),
                        })}
                      </title>
                    )}
                    <path
                      d={pointsToPath(line.points)}
                      stroke="transparent"
                      strokeWidth={DEPENDENCY_HIT_WIDTH}
                      fill="none"
                      strokeLinecap="butt"
                      strokeLinejoin="miter"
                      className="gantt-dependency-line-hit"
                    />
                  </g>
                ))}
              </svg>
              {canEditDependencies && hoveredDependencyControl && (
                <div
                  className="gantt-dependency-remove-control"
                  style={{
                    left: `${hoveredDependencyControl.mid.x}px`,
                    top: `${hoveredDependencyControl.mid.y}px`,
                  }}
                  onMouseEnter={() =>
                    handleDependencyLineMouseEnter(
                      hoveredDependencyControl.line,
                      hoveredDependencyControl.mid
                    )
                  }
                  onMouseLeave={scheduleClearHoveredDependencyControl}
                  onClick={e => e.stopPropagation()}
                >
                  <span className="gantt-dependency-remove-tooltip">
                    {t('task.removeDependencyTooltip', { defaultValue: 'Remove dependency' })}
                  </span>
                  <button
                    type="button"
                    className="gantt-dependency-remove-btn"
                    aria-label={t('task.removeDependencyTooltip', { defaultValue: 'Remove dependency' })}
                    disabled={isDeletingDependency}
                    onClick={() => handleRemoveDependency(hoveredDependencyControl.line)}
                  >
                    <CloseOutlined />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Task Creation Popover */}
        {taskPopover && taskPopover.visible && (
          <TaskCreationPopover
            taskPopover={taskPopover}
            showUnscheduledTasks={showUnscheduledTasks}
            unscheduledTasks={unscheduledTasks}
            unscheduledTasksLoading={unscheduledTasksLoading}
            unscheduledTasksError={unscheduledTasksError}
            onTaskNameChange={name =>
              setTaskPopover(prev => (prev ? { ...prev, taskName: name } : null))
            }
            onCreateTask={handleCreateTask}
            onCancel={handleCancel}
            onToggleUnscheduledTasks={handleToggleUnscheduledTasks}
            onSelectUnscheduledTask={handleSelectUnscheduledTask}
          />
        )}
      </>
    );
  }
);

GanttChart.displayName = 'GanttChart';

export default memo(GanttChart);
