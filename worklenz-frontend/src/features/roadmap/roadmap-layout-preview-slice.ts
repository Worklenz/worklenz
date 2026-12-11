import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import {
  DEFAULT_TASK_COLOR_RULE,
  TaskColorRule,
} from '@/pages/projects/projectView/gantt/utils/task-bar-color';

/**
 * Unsaved Roadmap layout preview, one entry per Roadmap tab. Nothing here is persisted:
 * saving, undo and "save as new tab" arrive with P7.
 */
export interface RoadmapLayoutPreview {
  taskColor: TaskColorRule;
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

export const selectPreviewTaskColor = (
  state: { roadmapLayoutPreviewReducer: RoadmapLayoutPreviewState },
  tabKey: string
): TaskColorRule => state.roadmapLayoutPreviewReducer.byTab[tabKey]?.taskColor ?? DEFAULT_TASK_COLOR_RULE;

export default roadmapLayoutPreviewSlice.reducer;
