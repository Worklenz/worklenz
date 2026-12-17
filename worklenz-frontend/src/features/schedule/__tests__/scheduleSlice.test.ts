import { describe, expect, it } from 'vitest';
import scheduleReducer, { fetchDateList, getWorking } from '../scheduleSlice';

describe('scheduleSlice', () => {
  it('keeps workingDays as an empty array when getWorking returns undefined workingDays', () => {
    const initialState = scheduleReducer(undefined, { type: '@@INIT' });

    const nextState = scheduleReducer(
      initialState,
      getWorking.fulfilled(
        {
          done: true,
          body: { workingDays: undefined as unknown as string[], workingHours: undefined as unknown as number },
        },
        'req-1',
        undefined
      )
    );

    expect(nextState.workingDays).toEqual([]);
    expect(nextState.workingHours).toBe(8);
  });

  it('handles missing date_data in fetchDateList.fulfilled without throwing', () => {
    const initialState = scheduleReducer(undefined, { type: '@@INIT' });

    const nextState = scheduleReducer(
      initialState,
      fetchDateList.fulfilled({ date_data: [] } as any, 'req-2', { date: new Date(), type: 'month' })
    );

    expect(nextState.dayCount).toBe(0);
  });
});
