import { createSlice, PayloadAction } from '@reduxjs/toolkit';

interface IApprovedOnlyState {
  /** An Owner or Admin asked for all logged time. One choice for every report until reload. */
  showAll: boolean;
}

const initialState: IApprovedOnlyState = { showAll: false };

const approvedOnlySlice = createSlice({
  name: 'approvedOnlyReducer',
  initialState,
  reducers: {
    setShowAllTime: (state, action: PayloadAction<boolean>) => {
      state.showAll = action.payload;
    },
  },
});

export const { setShowAllTime } = approvedOnlySlice.actions;
export default approvedOnlySlice.reducer;
