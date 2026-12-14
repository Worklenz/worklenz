import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ITimeLogsFilterRequest } from '@/types/reporting/time-logs.types';
import { getLastViewed } from '@/utils/report-last-viewed';
import { useTimeLogChanges } from './useTimeLogChanges';

const getTimeLogChanges = vi.hoisted(() => vi.fn());
vi.mock('@/api/reporting/reporting-time-logs.api.service', () => ({
  reportingTimeLogsApiService: { getTimeLogChanges },
}));

const answer = (snapshot: string) => ({
  done: true,
  body: { changed_entries: 0, removed_entries: 0, view_snapshot: snapshot },
});
const filters = (search: string) => ({ search }) as unknown as ITimeLogsFilterRequest;

describe('useTimeLogChanges', () => {
  beforeEach(() => localStorage.clear());

  it('does not count an answer the viewer moved on from as seen', async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    getTimeLogChanges
      .mockImplementationOnce(() => new Promise(resolve => (answerFirst = resolve)))
      .mockResolvedValue(answer('20:20:'));

    const { rerender, result } = renderHook(({ search }) => useTimeLogChanges(filters(search)), {
      initialProps: { search: 'a' },
    });
    rerender({ search: 'b' });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => answerFirst(answer('10:10:')));

    expect(getLastViewed(`time-logs:${JSON.stringify(filters('a'))}`)).toBeUndefined();
    expect(getLastViewed(`time-logs:${JSON.stringify(filters('b'))}`)).toBe('20:20:');
  });
});
