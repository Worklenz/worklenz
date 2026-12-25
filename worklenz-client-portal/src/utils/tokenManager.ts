const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** 32-bit signed int max (~24.8 days): passing a larger delay to setInterval/setTimeout overflows to 1ms. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

export const safeTimerDelay = (delayMs: number): number => {
  if (!Number.isFinite(delayMs)) return MAX_TIMER_DELAY_MS;
  return Math.min(Math.max(0, Math.floor(delayMs)), MAX_TIMER_DELAY_MS);
};

export class TokenManager {
  private static readonly TOKEN_KEY = "clientToken";
  private static readonly TOKEN_EXPIRY_KEY = "clientTokenExpiry";
  private static readonly LAST_REFRESH_AT_KEY = "clientTokenLastRefreshAt";
  /** Sessions last 30 days; refresh once the token is more than 1 day old (expiry < 29 days away). */
  private static readonly SESSION_DURATION_MS = 30 * DAY_MS;
  private static readonly REFRESH_AGE_MS = 1 * DAY_MS;
  private static readonly REFRESH_THRESHOLD =
    TokenManager.SESSION_DURATION_MS - TokenManager.REFRESH_AGE_MS; // 29 days
  private static readonly MIN_REFRESH_INTERVAL_MS = HOUR_MS; // at most once per hour

  static setToken(token: string, expiresAt?: string): void {
    localStorage.setItem(this.TOKEN_KEY, token);
    if (expiresAt) {
      localStorage.setItem(this.TOKEN_EXPIRY_KEY, expiresAt);
    }
  }

  static getToken(): string | null {
    return localStorage.getItem(this.TOKEN_KEY);
  }

  static getTokenExpiry(): string | null {
    return localStorage.getItem(this.TOKEN_EXPIRY_KEY);
  }

  static getLastRefreshAt(): number | null {
    const raw = localStorage.getItem(this.LAST_REFRESH_AT_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }

  static recordRefreshAttempt(nowMs: number = Date.now()): void {
    localStorage.setItem(this.LAST_REFRESH_AT_KEY, String(nowMs));
  }

  static clearToken(): void {
    localStorage.removeItem(this.TOKEN_KEY);
    localStorage.removeItem(this.TOKEN_EXPIRY_KEY);
    localStorage.removeItem(this.LAST_REFRESH_AT_KEY);
  }

  static isTokenValid(nowMs: number = Date.now()): boolean {
    const token = this.getToken();
    if (!token) return false;

    const expiry = this.getTokenExpiry();
    if (!expiry) return true; // If no expiry, assume valid

    const expiryTime = new Date(expiry).getTime();
    if (Number.isNaN(expiryTime)) return false;

    return nowMs < expiryTime;
  }

  static isTokenExpired(nowMs: number = Date.now()): boolean {
    return !this.isTokenValid(nowMs);
  }

  static shouldRefreshToken(nowMs: number = Date.now()): boolean {
    const token = this.getToken();
    if (!token) return false;

    const expiry = this.getTokenExpiry();
    if (!expiry) return false;

    const expiryTime = new Date(expiry).getTime();
    if (Number.isNaN(expiryTime)) return false;

    // Expired tokens are handled by the expiry check, not refreshed.
    if (nowMs >= expiryTime) return false;

    const lastRefreshAt = this.getLastRefreshAt();
    if (lastRefreshAt !== null && nowMs - lastRefreshAt < this.MIN_REFRESH_INTERVAL_MS) {
      return false;
    }

    // Refresh when token is more than one day old (expiry less than 29 days away).
    return expiryTime - nowMs < this.REFRESH_THRESHOLD;
  }

  static getTimeUntilExpiry(nowMs: number = Date.now()): number {
    const expiry = this.getTokenExpiry();
    if (!expiry) return Infinity;

    const expiryTime = new Date(expiry).getTime();
    if (Number.isNaN(expiryTime)) return 0;

    return Math.max(0, expiryTime - nowMs);
  }

  static formatTimeUntilExpiry(): string {
    const timeLeft = this.getTimeUntilExpiry();

    if (timeLeft === Infinity) return "Never expires";
    if (timeLeft <= 0) return "Expired";

    const days = Math.floor(timeLeft / DAY_MS);
    const hours = Math.floor((timeLeft % DAY_MS) / HOUR_MS);
    const minutes = Math.floor((timeLeft % HOUR_MS) / (60 * 1000));
    const seconds = Math.floor((timeLeft % (60 * 1000)) / 1000);

    if (days > 0) {
      return `${days}d ${hours}h`;
    } else if (hours > 0) {
      return `${hours}h ${minutes}m`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds}s`;
    } else {
      return `${seconds}s`;
    }
  }

  static startTokenExpiryCheck(
    onExpiry: () => void,
    checkInterval: number = 60000
  ): () => void {
    const delay = safeTimerDelay(checkInterval);
    const interval = setInterval(() => {
      if (this.isTokenExpired()) {
        onExpiry();
        clearInterval(interval);
      }
    }, delay);

    return () => clearInterval(interval);
  }

  static startTokenRefreshCheck(
    onRefresh: () => void,
    checkInterval: number = 60000
  ): () => void {
    const delay = safeTimerDelay(checkInterval);
    const interval = setInterval(() => {
      if (this.shouldRefreshToken()) {
        this.recordRefreshAttempt();
        onRefresh();
      }
    }, delay);

    return () => clearInterval(interval);
  }
}

export default TokenManager;
