import type { ILocalSession } from '@/types/auth/local-session.types';

const NEW_ACCOUNT_WINDOW_MS = 10 * 60 * 1000;
/** Kept across logout (see CacheCleanup), so signing in again does not count the signup twice. */
export const JOINED_SIGNUP_TRACKED_KEY = 'worklenz.joinedSignupTracked';

/**
 * True once for an account that was just created by accepting an invitation. Invitees
 * skip the setup wizard, so this is the only place their signup can be counted.
 */
export const claimJoinedSignup = (user: ILocalSession, now = Date.now()): boolean => {
  if (!user.id || !user.signed_up_via_invitation || !user.setup_completed || !user.joined_date) return false;
  if (!(now - new Date(user.joined_date).getTime() < NEW_ACCOUNT_WINDOW_MS)) return false;
  try {
    if (localStorage.getItem(JOINED_SIGNUP_TRACKED_KEY) === user.id) return false;
    localStorage.setItem(JOINED_SIGNUP_TRACKED_KEY, user.id);
  } catch {
    // Storage blocked: counting a reload twice is better than not counting the signup.
  }
  return true;
};
