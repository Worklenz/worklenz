import type { ILocalSession } from '@/types/auth/local-session.types';

const NEW_ACCOUNT_WINDOW_MS = 10 * 60 * 1000;
/** Kept across logout (see CacheCleanup), so signing in again does not count the signup twice. */
export const JOINED_SIGNUP_TRACKED_KEY = 'worklenz.joinedSignupTracked';

/**
 * True once for an account that was just created by accepting an invitation. Invitees
 * skip the setup wizard, so this is the only place their signup can be counted. `justJoined` says
 * they accepted one a moment ago, which counts however long ago they registered.
 */
export const claimJoinedSignup = (
  user: ILocalSession,
  { now = Date.now(), justJoined = false } = {}
): boolean => {
  if (!user.id || !user.signed_up_via_invitation || !user.setup_completed) return false;
  const isNewAccount =
    !!user.joined_date && now - new Date(user.joined_date).getTime() < NEW_ACCOUNT_WINDOW_MS;
  if (!justJoined && !isNewAccount) return false;
  try {
    if (localStorage.getItem(JOINED_SIGNUP_TRACKED_KEY) === user.id) return false;
    localStorage.setItem(JOINED_SIGNUP_TRACKED_KEY, user.id);
  } catch {
    // Storage blocked: counting a reload twice is better than not counting the signup.
  }
  return true;
};
