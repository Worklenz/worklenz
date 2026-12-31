import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheCleanup } from './cache-cleanup';
import { COOKIE_CONSENT_STORAGE_KEY } from './consentManager';
import { JOINED_SIGNUP_TRACKED_KEY } from './joinedSignup';

describe('CacheCleanup.clearAllCaches', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    localStorage.clear();
  });

  it('forgets session data but keeps cookie consent and the counted signup', async () => {
    localStorage.setItem('session', 'x');
    localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, 'consent');
    localStorage.setItem(JOINED_SIGNUP_TRACKED_KEY, 'u-1');

    await CacheCleanup.clearAllCaches();

    expect(localStorage.getItem('session')).toBeNull();
    expect(localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY)).toBe('consent');
    expect(localStorage.getItem(JOINED_SIGNUP_TRACKED_KEY)).toBe('u-1');
  });
});
