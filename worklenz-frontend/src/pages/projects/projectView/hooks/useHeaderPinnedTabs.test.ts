import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readHeaderPinnedTabs: vi.fn<(projectId: string) => string[]>(),
  writeHeaderPinnedTabs: vi.fn<(projectId: string, keys: string[]) => void>(),
}));

vi.mock('../utils/headerPinnedTabsStorage', () => ({
  readHeaderPinnedTabs: mocks.readHeaderPinnedTabs,
  writeHeaderPinnedTabs: mocks.writeHeaderPinnedTabs,
}));

import { useHeaderPinnedTabs } from './useHeaderPinnedTabs';

describe('useHeaderPinnedTabs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readHeaderPinnedTabs.mockReturnValue([]);
  });

  it('returns empty list when projectId is undefined and ignores toggles', () => {
    const { result } = renderHook(() => useHeaderPinnedTabs(undefined));

    expect(result.current.headerPinnedTabs).toEqual([]);
    expect(mocks.readHeaderPinnedTabs).not.toHaveBeenCalled();

    act(() => {
      result.current.toggleHeaderPinnedTab('updates', true);
    });
    expect(result.current.headerPinnedTabs).toEqual([]);
    expect(mocks.writeHeaderPinnedTabs).not.toHaveBeenCalled();
  });

  it('loads stored pinned tabs on mount and when projectId changes', () => {
    mocks.readHeaderPinnedTabs.mockImplementation(id =>
      id === 'proj-1' ? ['updates'] : ['all-attachments']
    );

    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: string | undefined }) => useHeaderPinnedTabs(projectId),
      { initialProps: { projectId: 'proj-1' } }
    );

    expect(result.current.headerPinnedTabs).toEqual(['updates']);

    rerender({ projectId: 'proj-2' });
    expect(result.current.headerPinnedTabs).toEqual(['all-attachments']);
  });

  it('pins, deduplicates, unpins, and persists changes to storage', () => {
    mocks.readHeaderPinnedTabs.mockReturnValueOnce(['updates']);
    const { result } = renderHook(() => useHeaderPinnedTabs('proj-1'));

    act(() => {
      result.current.toggleHeaderPinnedTab('all-attachments', true);
    });
    expect(result.current.headerPinnedTabs).toEqual(['updates', 'all-attachments']);
    expect(mocks.writeHeaderPinnedTabs).toHaveBeenLastCalledWith('proj-1', [
      'updates',
      'all-attachments',
    ]);

    act(() => {
      result.current.toggleHeaderPinnedTab('updates', true);
    });
    expect(result.current.headerPinnedTabs).toEqual(['updates', 'all-attachments']);

    act(() => {
      result.current.toggleHeaderPinnedTab('updates', false);
    });
    expect(result.current.headerPinnedTabs).toEqual(['all-attachments']);
    expect(mocks.writeHeaderPinnedTabs).toHaveBeenLastCalledWith('proj-1', ['all-attachments']);
  });
});
