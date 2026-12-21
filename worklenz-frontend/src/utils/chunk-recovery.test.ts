import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recoverChunkError } from './chunk-recovery';

describe('recoverChunkError', () => {
  beforeEach(() => sessionStorage.clear());

  it('reloads once for a failed dynamic import and avoids a reload loop', () => {
    const reload = vi.fn();
    const error = new TypeError('Failed to fetch dynamically imported module: /assets/report.js');

    expect(recoverChunkError(error, reload)).toBe(true);
    expect(recoverChunkError(error, reload)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload for an unrelated error', () => {
    const reload = vi.fn();
    expect(recoverChunkError(new Error('Rendering failed'), reload)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not resume automatic reloads after time passes', () => {
    vi.useFakeTimers();
    try {
      const reload = vi.fn();
      const error = new Error('Loading chunk 12 failed');
      expect(recoverChunkError(error, reload)).toBe(true);
      vi.advanceTimersByTime(60_000);
      expect(recoverChunkError(error, reload)).toBe(false);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not reload if session storage is unavailable', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => { throw new Error('Storage denied'); },
    });
    try {
      const reload = vi.fn();
      expect(recoverChunkError(new Error('Loading chunk 12 failed'), reload)).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shares the guard across different chunk errors', () => {
    const reload = vi.fn();
    expect(recoverChunkError('Unable to preload CSS', reload)).toBe(true);
    expect(recoverChunkError(new Error('Loading chunk 12 failed'), reload)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
