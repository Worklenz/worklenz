const KEY = 'clientPortalReturnTo';
const RETURN_ORG_KEY = 'clientPortalReturnOrganizationId';
const PREFILL_EMAIL_KEY = 'clientPortalPrefillEmail';

// Paths that must never be a post-sign-in destination.
const BLOCKED = /^\/(auth|login|invite|go|access-removed|forgot-password|organization-invite)(\/|\?|$)/;

/** Only same-origin app paths are accepted, so a crafted value can't redirect off-site. */
export const isSafeReturnPath = (path: string | null | undefined): path is string =>
  typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') && !BLOCKED.test(path);

/** Remember where the person was going, so sign-in lands them there (survives the emailed-link `/invite` step). */
export const saveReturnTo = (path: string): void => {
  if (!isSafeReturnPath(path)) return;
  try {
    if (sessionStorage.getItem(KEY) !== path) {
      sessionStorage.removeItem(RETURN_ORG_KEY);
    }
    sessionStorage.setItem(KEY, path);
  } catch {
    // sessionStorage unavailable: sign-in falls back to the dashboard
  }
};

export const peekReturnTo = (): string | null => {
  try {
    const value = sessionStorage.getItem(KEY);
    return isSafeReturnPath(value) ? value : null;
  } catch {
    return null;
  }
};

export const clearReturnTo = (): void => {
  try {
    sessionStorage.removeItem(KEY);
    sessionStorage.removeItem(RETURN_ORG_KEY);
  } catch {
    // ignore
  }
};

/** Remember the team the saved return path belongs to, so verification restores it before navigating. */
export const saveReturnOrganization = (organizationId: string | null | undefined): void => {
  const trimmed = typeof organizationId === 'string' ? organizationId.trim() : '';
  if (!trimmed) return;
  try {
    sessionStorage.setItem(RETURN_ORG_KEY, trimmed);
  } catch {
    // ignore
  }
};

export const peekReturnOrganization = (): string | null => {
  try {
    const value = sessionStorage.getItem(RETURN_ORG_KEY);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
};

export const clearReturnOrganization = (): void => {
  try {
    sessionStorage.removeItem(RETURN_ORG_KEY);
  } catch {
    // ignore
  }
};

/** Temporarily remembers the user's email for the sign-in form without putting it in the URL. */
export const savePrefillEmail = (email: string | null | undefined): void => {
  const trimmed = typeof email === 'string' ? email.trim() : '';
  if (!trimmed) return;
  try {
    sessionStorage.setItem(PREFILL_EMAIL_KEY, trimmed);
  } catch {
    // ignore
  }
};

export const peekPrefillEmail = (): string | null => {
  try {
    const value = sessionStorage.getItem(PREFILL_EMAIL_KEY);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
};

export const clearPrefillEmail = (): void => {
  try {
    sessionStorage.removeItem(PREFILL_EMAIL_KEY);
  } catch {
    // ignore
  }
};
