import { createAsyncThunk, createSlice, PayloadAction } from '@reduxjs/toolkit';
import logger from '@/utils/errorLogger';
import { categoriesApiService } from '@api/settings/categories/categories.api.service';
import { IProjectCategoryViewModel } from '@/types/project/projectCategory.types';
import { setCategories } from '../../projectsSlice';

type ProjectCategoryState = {
  initialized: boolean;
  projectCategories: IProjectCategoryViewModel[];
  loading: boolean;
};

// Async thunks
export const fetchProjectCategories = createAsyncThunk(
  'projectCategories/fetchAll',
  async (_, { rejectWithValue }) => {
    try {
      const response = await categoriesApiService.getCategories();
      return response.body;
    } catch (error) {
      logger.error('Fetch Project Categories', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to fetch project categories');
    }
  }
);

export const createProjectCategory = createAsyncThunk(
  'projectCategories/create',
  async (category: Partial<IProjectCategoryViewModel>, { rejectWithValue }) => {
    try {
      const response = await categoriesApiService.createCategory(category);
      // Soft failures (e.g. duplicate name) return HTTP 200 with done:false —
      // reject so callers don't treat them as success.
      if (!response.done) {
        return rejectWithValue(response.message || 'Failed to create project category');
      }
      return response.body;
    } catch (error) {
      logger.error('Create Project Category', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to create project category');
    }
  }
);

export const updateProjectCategory = createAsyncThunk(
  'projectCategories/update',
  async (category: IProjectCategoryViewModel, { rejectWithValue }) => {
    try {
      // Map color_code to color as expected by the API service
      const response = await categoriesApiService.updateCategory({
        id: category.id!,
        name: category.name!,
        color: category.color_code || '',
      });
      if (!response.done) {
        return rejectWithValue(response.message || 'Failed to update project category');
      }
      return response.body;
    } catch (error) {
      logger.error('Update Project Category', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to update project category');
    }
  }
);

export const deleteProjectCategory = createAsyncThunk(
  'projectCategories/delete',
  async (id: string, { rejectWithValue }) => {
    try {
      const response = await categoriesApiService.deleteCategory(id);
      if (!response.done) {
        return rejectWithValue(response.message || 'Failed to delete project category');
      }
      return id;
    } catch (error) {
      logger.error('Delete Project Category', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to delete project category');
    }
  }
);

const initialState: ProjectCategoryState = {
  projectCategories: [],
  initialized: false,
  loading: false,
};

const projectCategoriesSlice = createSlice({
  name: 'projectCategories',
  initialState,
  reducers: {
    searchCategories: (state, action: PayloadAction<string>) => {
      // If needed, implement local search filtering here
      // This is useful if you want to filter already loaded categories client-side
    },
    addCategory: (state, action: PayloadAction<IProjectCategoryViewModel>) => {
      state.projectCategories.push(action.payload);
    },
    deleteCategory: (state, action: PayloadAction<string>) => {
      state.projectCategories = state.projectCategories.filter(cat => cat.id !== action.payload);
    },
  },
  extraReducers: builder => {
    // Fetch categories
    builder
      .addCase(fetchProjectCategories.pending, state => {
        state.loading = true;
      })
      .addCase(fetchProjectCategories.fulfilled, (state, action) => {
        state.projectCategories = action.payload;
        state.loading = false;
        state.initialized = true;
      })
      .addCase(fetchProjectCategories.rejected, state => {
        state.loading = false;
        state.initialized = true;
      });

    // Create category
    builder
      .addCase(createProjectCategory.pending, state => {
        state.loading = true;
      })
      .addCase(createProjectCategory.fulfilled, (state, action) => {
        if (action.payload) {
          state.projectCategories.push(action.payload);
        }
        state.loading = false;
      })
      .addCase(createProjectCategory.rejected, state => {
        state.loading = false;
      });

    // Update category
    builder
      .addCase(updateProjectCategory.pending, state => {
        state.loading = true;
      })
      .addCase(updateProjectCategory.fulfilled, (state, action) => {
        const index = state.projectCategories.findIndex(cat => cat.id === action.payload.id);
        if (index !== -1) {
          state.projectCategories[index] = action.payload;
        }
        state.loading = false;
      })
      .addCase(updateProjectCategory.rejected, state => {
        state.loading = false;
      });

    // Delete category
    builder
      .addCase(deleteProjectCategory.pending, state => {
        state.loading = true;
      })
      .addCase(deleteProjectCategory.fulfilled, (state, action) => {
        state.projectCategories = state.projectCategories.filter(cat => cat.id !== action.payload);
        state.loading = false;
      })
      .addCase(deleteProjectCategory.rejected, state => {
        state.loading = false;
      });
  },
});

export const { searchCategories, addCategory, deleteCategory } = projectCategoriesSlice.actions;
export default projectCategoriesSlice.reducer;
