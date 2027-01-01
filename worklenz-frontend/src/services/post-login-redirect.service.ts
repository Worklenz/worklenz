const STORAGE_KEY = 'worklenz_post_login_redirect';
const MAX_AGE_MS = 15 * 60 * 1000;
export const EMAIL_VERIFIED_PATH = '/auth/email-verified';
const ALLOWED_PATHS = ['/worklenz/mcp/authorize', EMAIL_VERIFIED_PATH];

interface IStoredRedirect {
  path: string;
  storedAt: number;
}

// Only fixed in-app pages may be stored, so a crafted link can never turn this into an open redirect.
const isAllowedPath = (path: string): boolean => {
  if (!path.startsWith('/') || path.startsWith('//')) return false;
  try {
    const url = new URL(path, window.location.origin);
    return url.origin === window.location.origin && ALLOWED_PATHS.includes(url.pathname);
  } catch {
    return false;
  }
};

/** Remembers a page to return to after login (the MCP consent screen, confirming an email). */
export const postLoginRedirectService = {
  store(path: string): void {
    if (!isAllowedPath(path)) return;
    try {
      const value: IStoredRedirect = { path, storedAt: Date.now() };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch {
      // storage unavailable: the user simply lands on the default page after login
    }
  },

  /** Returns the stored page once (and forgets it), or null if none, expired or not allowed. */
  consume(): string | null {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      sessionStorage.removeItem(STORAGE_KEY);
      if (!raw) return null;
      const { path, storedAt } = JSON.parse(raw) as IStoredRedirect;
      if (typeof path !== 'string' || Date.now() - Number(storedAt) > MAX_AGE_MS) return null;
      return isAllowedPath(path) ? path : null;
    } catch {
      return null;
    }
  },

  /** Same, but only for one page; anything else stays stored. */
  consumeIf(pathname: string): string | null {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      const path = raw ? (JSON.parse(raw) as IStoredRedirect).path : '';
      return String(path).split('?')[0] === pathname ? this.consume() : null;
    } catch {
      return null;
    }
  },

  clear(): void {
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // nothing to clear
    }
  },
};
