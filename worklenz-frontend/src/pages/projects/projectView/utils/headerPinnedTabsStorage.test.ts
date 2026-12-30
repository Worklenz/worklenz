import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  headerPinnedTabsStorageKey,
  readHeaderPinnedTabs,
  writeHeaderPinnedTabs,
} from './headerPinnedTabsStorage';

describe('headerPinnedTabsStorage', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('builds a project-scoped storage key', () => {
    expect(headerPinnedTabsStorageKey('proj-123')).toBe('worklenz.headerPinnedTabs.proj-123');
  });

  it('returns an empty array when nothing is stored', () => {
    expect(readHeaderPinnedTabs('proj-1')).toEqual([]);
  });

  it('reads valid string keys and filters non-string entries', () => {
    localStorage.setItem(
      headerPinnedTabsStorageKey('proj-1'),
      JSON.stringify(['roadmap', 42, null, 'workload', { key: 'x' }])
    );

    expect(readHeaderPinnedTabs('proj-1')).toEqual(['roadmap', 'workload']);
  });

  it('returns an empty array for non-array JSON or malformed JSON', () => {
    localStorage.setItem(headerPinnedTabsStorageKey('proj-1'), JSON.stringify({ tab: 'roadmap' }));
    expect(readHeaderPinnedTabs('proj-1')).toEqual([]);

    localStorage.setItem(headerPinnedTabsStorageKey('proj-1'), '{invalid-json');
    expect(readHeaderPinnedTabs('proj-1')).toEqual([]);
  });

  it('returns an empty array if localStorage.getItem throws', () => {
    vi.spyOn(localStorage, 'getItem').mockImplementationOnce(() => {
      throw new Error('storage disabled');
    });

    expect(readHeaderPinnedTabs('proj-1')).toEqual([]);
  });

  it('writes tab keys to localStorage and ignores write failures', () => {
    writeHeaderPinnedTabs('proj-1', ['roadmap', 'workload']);
    expect(localStorage.getItem(headerPinnedTabsStorageKey('proj-1'))).toBe(
      JSON.stringify(['roadmap', 'workload'])
    );

    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded');
    });
    expect(() => writeHeaderPinnedTabs('proj-1', ['files'])).not.toThrow();
  });
});
