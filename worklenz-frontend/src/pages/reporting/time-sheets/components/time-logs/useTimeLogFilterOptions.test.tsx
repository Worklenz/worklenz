import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useStaticFilterOptions } from './useTimeLogFilterOptions';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key: string, options: { defaultValue: string }) => options.defaultValue }),
}));
vi.mock('@/api/reporting/reporting-time-logs.api.service', () => ({
  reportingTimeLogsApiService: { getProjects: vi.fn().mockResolvedValue({ done: true, body: [] }) },
}));
vi.mock('@/api/settings/practices/practices.api.service', () => ({
  practicesApiService: {
    getPractices: vi.fn().mockResolvedValue({
      done: true,
      body: { data: [{ id: 'practice-1', name: 'Practice &#65;' }] },
    }),
  },
}));
vi.mock('@/api/clients/clients.api.service', () => ({
  clientsApiService: { getClientsLookup: vi.fn().mockResolvedValue({ done: true, body: [] }) },
}));

describe('useStaticFilterOptions', () => {
  it('preserves literal entity text in practice names', async () => {
    const { result } = renderHook(() => useStaticFilterOptions());

    await waitFor(() => expect(result.current.practices.loading).toBe(false));
    expect(result.current.practices.options).toContainEqual({
      value: 'practice-1',
      label: 'Practice &#65;',
    });
  });
});
