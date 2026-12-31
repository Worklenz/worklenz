import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import projectRoadmapLayoutApiService from '@/api/projects/project-roadmap-layout.api.service';
import { IRoadmapLayout, RoadmapTaskColor } from '@/types/project/project-saved-views.types';

/**
 * The built-in Roadmap tab's saved layout. Roadmap tabs (saved views) live in the saved-views
 * slice; this is the one per-project layout row that the built-in tab uses.
 */
interface RoadmapLayoutState {
  projectId: string | null;
  taskColor: RoadmapTaskColor;
  canUndo: boolean;
  loaded: boolean;
}

const initialState: RoadmapLayoutState = {
  projectId: null,
  taskColor: 'default',
  canUndo: false,
  loaded: false,
};

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

export const fetchRoadmapLayout = createAsyncThunk<IRoadmapLayout, string, { rejectValue: string }>(
  'roadmapLayout/fetch',
  async (projectId, { rejectWithValue }) => {
    try {
      const response = await projectRoadmapLayoutApiService.get(projectId);
      if (!response.done) return rejectWithValue(response.message || 'Failed to load the layout');
      return response.body;
    } catch (error) {
      return rejectWithValue(errorMessage(error, 'Failed to load the layout'));
    }
  }
);

export const saveRoadmapLayout = createAsyncThunk<
  IRoadmapLayout,
  { projectId: string; taskColor: RoadmapTaskColor },
  { rejectValue: string }
>('roadmapLayout/save', async ({ projectId, taskColor }, { rejectWithValue }) => {
  try {
    const response = await projectRoadmapLayoutApiService.save(projectId, taskColor);
    if (!response.done) return rejectWithValue(response.message || 'Failed to save the layout');
    return response.body;
  } catch (error) {
    return rejectWithValue(errorMessage(error, 'Failed to save the layout'));
  }
});

export const undoRoadmapLayout = createAsyncThunk<
  IRoadmapLayout,
  { projectId: string },
  { rejectValue: string }
>('roadmapLayout/undo', async ({ projectId }, { rejectWithValue }) => {
  try {
    const response = await projectRoadmapLayoutApiService.undo(projectId);
    if (!response.done) return rejectWithValue(response.message || 'Failed to undo the save');
    return response.body;
  } catch (error) {
    return rejectWithValue(errorMessage(error, 'Failed to undo the save'));
  }
});

const roadmapLayoutSlice = createSlice({
  name: 'roadmapLayout',
  initialState,
  reducers: {
    resetRoadmapLayout: () => initialState,
  },
  extraReducers: builder => {
    builder
      .addCase(fetchRoadmapLayout.pending, (state, action) => {
        if (state.projectId !== action.meta.arg) {
          // A different project: forget the previous one's rule right away.
          Object.assign(state, initialState, { projectId: action.meta.arg });
        }
      })
      .addCase(fetchRoadmapLayout.fulfilled, (state, action) => {
        if (state.projectId !== action.meta.arg) return;
        state.taskColor = action.payload.task_color;
        state.canUndo = action.payload.can_undo;
        state.loaded = true;
      })
      .addCase(fetchRoadmapLayout.rejected, (state, action) => {
        if (state.projectId === action.meta.arg) state.loaded = true;
      })
      .addCase(saveRoadmapLayout.fulfilled, (state, action) => {
        if (state.projectId !== action.meta.arg.projectId) return;
        state.taskColor = action.payload.task_color;
        state.canUndo = action.payload.can_undo;
      })
      .addCase(undoRoadmapLayout.fulfilled, (state, action) => {
        if (state.projectId !== action.meta.arg.projectId) return;
        state.taskColor = action.payload.task_color;
        state.canUndo = action.payload.can_undo;
      });
  },
});

export const { resetRoadmapLayout } = roadmapLayoutSlice.actions;
export default roadmapLayoutSlice.reducer;
