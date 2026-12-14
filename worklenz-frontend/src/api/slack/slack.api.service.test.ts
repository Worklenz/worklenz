import { beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '@api/api-client';
import { slackApiService } from './slack.api.service';

vi.mock('@api/api-client', () => ({ default: { patch: vi.fn() } }));

describe('slackApiService.updateChannelConfig', () => {
  beforeEach(() => vi.mocked(apiClient.patch).mockReset());

  it('resolves when the server confirms the update', async () => {
    vi.mocked(apiClient.patch).mockResolvedValue({ data: { done: true } });
    await expect(
      slackApiService.updateChannelConfig('c1', { isActive: false })
    ).resolves.toBeUndefined();
  });

  it('rejects a handled server error returned with HTTP 200', async () => {
    vi.mocked(apiClient.patch).mockResolvedValue({ data: { done: false, message: 'Forbidden' } });
    await expect(slackApiService.updateChannelConfig('c1', { isActive: true })).rejects.toThrow(
      'Forbidden'
    );
  });
});
