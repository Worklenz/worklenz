/** Fired when the server ends the current session (401 SESSION_ENDED). */
export const SESSION_ENDED_EVENT = 'client-session-ended';

const NOTICE_KEY = 'clientPortalSessionEndedNotice';

interface ErrorBodyShape {
  body?: { code?: unknown } | null;
}

/** True when the server answered with the machine-readable SESSION_ENDED code. */
export const isSessionEndedBody = (data: unknown): boolean =>
  ((data ?? {}) as ErrorBodyShape).body?.code === 'SESSION_ENDED';

/** True when a response means the session itself ended (not that access was removed). */
export const isSessionEndedResponse = (status: number | string | undefined, data: unknown): boolean =>
  status === 401 && isSessionEndedBody(data);

export const setSessionEndedNotice = (): void => {
  try {
    sessionStorage.setItem(NOTICE_KEY, '1');
  } catch {
    // sessionStorage unavailable
  }
};

export const peekSessionEndedNotice = (): boolean => {
  try {
    return sessionStorage.getItem(NOTICE_KEY) === '1';
  } catch {
    return false;
  }
};

export const clearSessionEndedNotice = (): void => {
  try {
    sessionStorage.removeItem(NOTICE_KEY);
  } catch {
    // ignore
  }
};

/** Clears stored session tokens and notifies the app to return to sign-in. */
export const signalSessionEnded = (): void => {
  localStorage.removeItem('clientToken');
  localStorage.removeItem('clientTokenExpiry');
  localStorage.removeItem('clientTokenLastRefreshAt');
  setSessionEndedNotice();
  window.dispatchEvent(new CustomEvent(SESSION_ENDED_EVENT));
};
