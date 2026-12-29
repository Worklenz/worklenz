import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import {
  financeOverviewApiService,
  IFinanceOverviewProject,
} from '@/api/finance-overview/finance-overview.api.service';
import type { IApprovedOnlyMeta } from '@/types/common.types';

interface FinanceOverviewState {
  loading: boolean;
  projects: IFinanceOverviewProject[];
  error: string | null;
  approvedOnly?: IApprovedOnlyMeta;
}

const initialState: FinanceOverviewState = {
  loading: false,
  projects: [],
  error: null,
};

export const fetchFinanceOverview = createAsyncThunk(
  'financeOverview/fetch',
  async (_, { getState, rejectWithValue }) => {
    try {
      const showAll = (getState() as { approvedOnlyReducer?: { showAll: boolean } })
        .approvedOnlyReducer?.showAll;
      const res = await financeOverviewApiService.getPortfolioFinance(showAll);
      return { projects: res.body?.projects ?? [], approvedOnly: res.approved_only };
    } catch (err: any) {
      return rejectWithValue(err.message ?? 'Failed to load finance overview');
    }
  }
);

const financeOverviewSlice = createSlice({
  name: 'financeOverview',
  initialState,
  reducers: {},
  extraReducers: builder => {
    builder
      .addCase(fetchFinanceOverview.pending, state => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchFinanceOverview.fulfilled, (state, action) => {
        state.loading = false;
        state.projects = action.payload.projects;
        state.approvedOnly = action.payload.approvedOnly;
      })
      .addCase(fetchFinanceOverview.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      });
  },
});

export default financeOverviewSlice.reducer;
