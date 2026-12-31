import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import {
  DEFAULT_TASK_COLOR_RULE,
  TaskColorRule,
} from '@/pages/projects/projectView/gantt/utils/task-bar-color';

/**
 * Unsaved Roadmap layout preview, one entry per Roadmap tab. Nothing here is persisted: the
 * Layout panel's Save / Save as new tab write it to the server (roadmap-layout.slice.ts and the
 * saved-views slice). A tab without an entry shows its saved rule.
 */
export interface RoadmapLayoutPreview {
  taskColor: TaskColorRule;
}

/** The slices of root state the selectors below read. The saved ones are optional so the preview
 * slice can still be used on its own. */
export interface RoadmapLayoutSelectorState {
  roadmapLayoutPreviewReducer: RoadmapLayoutPreviewState;
  roadmapLayoutReducer?: { projectId: string | null; taskColor: TaskColorRule };
  savedViewsReducer?: {
    roadmapViews?: { id: string; config: { task_color: TaskColorRule } }[];
  };
}

interface RoadmapLayoutPreviewState {
  byTab: Record<string, RoadmapLayoutPreview>;
}

const initialState: RoadmapLayoutPreviewState = { byTab: {} };

export const DEFAULT_ROADMAP_TAB_ID = 'default';

/** Redux key for a Roadmap tab. Until saved tabs exist in the UI, the project's own tab. */
export const getRoadmapTabKey = (projectId: string, tabId: string = DEFAULT_ROADMAP_TAB_ID) =>
  `${projectId}:${tabId}`;

const roadmapLayoutPreviewSlice = createSlice({
  name: 'roadmapLayoutPreview',
  initialState,
  reducers: {
    setPreviewTaskColor: (state, action: PayloadAction<{ tabKey: string; rule: TaskColorRule }>) => {
      const { tabKey, rule } = action.payload;
      state.byTab[tabKey] = { ...state.byTab[tabKey], taskColor: rule };
    },
    resetRoadmapLayoutPreview: (state, action: PayloadAction<{ tabKey: string }>) => {
      delete state.byTab[action.payload.tabKey];
    },
  },
});

export const { setPreviewTaskColor, resetRoadmapLayoutPreview } = roadmapLayoutPreviewSlice.actions;

/** The unsaved preview for a tab, or undefined when the tab is showing its saved rule. */
export const selectPreviewOverride = (
  state: Pick<RoadmapLayoutSelectorState, 'roadmapLayoutPreviewReducer'>,
  tabKey: string
): TaskColorRule | undefined => state.roadmapLayoutPreviewReducer.byTab[tabKey]?.taskColor;

/** The rule last saved for a tab: its saved view's rule, or the project's built-in layout. */
export const selectSavedTaskColor = (
  state: RoadmapLayoutSelectorState,
  projectId: string,
  tabId?: string
): TaskColorRule => {
  if (tabId && tabId !== DEFAULT_ROADMAP_TAB_ID) {
    const view = state.savedViewsReducer?.roadmapViews?.find(item => item.id === tabId);
    return view?.config.task_color ?? DEFAULT_TASK_COLOR_RULE;
  }
  const layout = state.roadmapLayoutReducer;
  return layout && layout.projectId === projectId ? layout.taskColor : DEFAULT_TASK_COLOR_RULE;
};

/** What the tab shows right now: the unsaved preview if there is one, otherwise the saved rule. */
export const selectEffectiveTaskColor = (
  state: RoadmapLayoutSelectorState,
  projectId: string,
  tabId?: string
): TaskColorRule =>
  selectPreviewOverride(state, getRoadmapTabKey(projectId, tabId)) ??
  selectSavedTaskColor(state, projectId, tabId);

/** Kept for callers that only care about the preview itself (falls back to the default rule). */
export const selectPreviewTaskColor = (
  state: Pick<RoadmapLayoutSelectorState, 'roadmapLayoutPreviewReducer'>,
  tabKey: string
): TaskColorRule => selectPreviewOverride(state, tabKey) ?? DEFAULT_TASK_COLOR_RULE;

export default roadmapLayoutPreviewSlice.reducer;
