import { beforeEach, describe, expect, it, vi } from 'vitest';
import { labelsApiService } from './labels.api.service';

const mocks = vi.hoisted(() => ({ delete: vi.fn() }));

vi.mock('@api/api-client', () => ({ default: { delete: mocks.delete } }));

describe('labelsApiService.deleteById', () => {
  beforeEach(() => {
    mocks.delete.mockReset();
    mocks.delete.mockResolvedValue({ data: { done: true } });
  });

  it('keeps the in-use answer of a non-forced delete out of the error toast', async () => {
    await labelsApiService.deleteById('l1');

    expect(mocks.delete).toHaveBeenCalledWith(expect.stringMatching(/\/labels\/team\/l1$/), {
      headers: { 'X-Silent-Request': '1' },
    });
  });

  it('sends a forced delete without the silent header', async () => {
    await labelsApiService.deleteById('l1', true);

    expect(mocks.delete).toHaveBeenCalledWith(
      expect.stringMatching(/\/labels\/team\/l1\?force=true$/),
      undefined
    );
  });
});
