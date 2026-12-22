import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTabLabels } from './useTabLabels';

const mocks = vi.hoisted(() => ({
  updateTabLabels: vi.fn(),
  language: 'en',
  t: (key: string) => key,
}));

vi.mock('@/lib/project/project-view-constants', () => ({
  updateTabLabels: mocks.updateTabLabels,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: mocks.t,
    i18n: { language: mocks.language },
  }),
}));

describe('useTabLabels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.language = 'en';
    mocks.t = (key: string) => key;
  });

  it('calls updateTabLabels on mount and returns translationsReady as true', () => {
    const { result } = renderHook(() => useTabLabels());

    expect(result.current).toBe(true);
    expect(mocks.updateTabLabels).toHaveBeenCalledTimes(2);
  });

  it('updates tab labels again when i18n language or t changes', () => {
    const { rerender } = renderHook(() => useTabLabels());
    expect(mocks.updateTabLabels).toHaveBeenCalledTimes(2);

    mocks.language = 'es';
    mocks.t = (key: string) => `es:${key}`;
    rerender();

    expect(mocks.updateTabLabels).toHaveBeenCalledTimes(4);
  });
});
