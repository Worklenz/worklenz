const APPSUMO_POPUP_LAST_SHOWN_KEY = 'appsumo-popup-last-shown';
const APPSUMO_SESSION_INTERRUPTION_KEY = 'appsumo-popup-session-interruption';
const MIN_APPSUMO_POPUP_FREQUENCY_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const APPSUMO_INTENT_POPUP_EVENT = 'worklenz:appsumo-intent-popup';

export interface AppSumoIntentEventDetail {
  source: string;
}

/** Compact image still used in the notifications drawer footer. */
export const APPSUMO_DRAWER_IMAGE_URL =
  'https://s3.dualstack.us-west-2.amazonaws.com/worklenz.com/appsumo-promo/worklenz-appusumo-70-discount-promo.webp';

/** @deprecated Popup is now an interactive banner; kept for any legacy imports. */
export const APPSUMO_POPUP_IMAGE_URL = APPSUMO_DRAWER_IMAGE_URL;

export type AppSumoBillingPeriod = 'monthly' | 'annual';

/** AppSumo Expansion pricing (USD per active user / month). */
export const APPSUMO_PROMO_PRICING: Record<
  AppSumoBillingPeriod,
  { price: number; regular: number }
> = {
  monthly: { price: 6, regular: 12 },
  annual: { price: 5, regular: 10 },
};

export const APPSUMO_PROMO_DEFAULT_BILLING: AppSumoBillingPeriod = 'annual';

/**
 * Local pre-check: true if the AppSumo popup was shown more recently than
 * `frequencyDays` ago in this browser. This is only a cache to skip a request —
 * localStorage is wiped on logout, so the server (`users.appsumo_popup_last_shown_at`,
 * via `claimAppSumoPopup`) is the source of truth for the cadence.
 * `frequencyDays` comes from the backend (`user.appsumo_popup_frequency_days`
 * on /secure/verify, i.e. APPSUMO_POPUP_FREQUENCY_DAYS) so ops can tune the
 * cadence without a frontend deploy; falls back to weekly if the backend
 * hasn't provided a value.
 */
export const hasAppSumoPopupBeenShownRecently = (
  frequencyDays: number = MIN_APPSUMO_POPUP_FREQUENCY_DAYS
): boolean => {
  try {
    const raw = localStorage.getItem(APPSUMO_POPUP_LAST_SHOWN_KEY);
    if (!raw) return false;

    // Pre-existing values were stamped as `Date().toDateString()` rather than
    // epoch ms — fall back to Date.parse so a dismissal recorded just before
    // this change shipped isn't treated as never having happened.
    const lastShownAt = Number(raw) || Date.parse(raw);
    if (!Number.isFinite(lastShownAt)) return false;

    const effectiveFrequencyDays =
      Number.isFinite(frequencyDays) && frequencyDays > 0
        ? Math.max(frequencyDays, MIN_APPSUMO_POPUP_FREQUENCY_DAYS)
        : MIN_APPSUMO_POPUP_FREQUENCY_DAYS;

    return Date.now() - lastShownAt < effectiveFrequencyDays * MS_PER_DAY;
  } catch {
    return false;
  }
};

/**
 * Stamps the current time locally when the popup opens (not when it is closed),
 * so a reload won't re-show it until the configured frequency has elapsed.
 */
export const markAppSumoPopupShown = (): void => {
  try {
    localStorage.setItem(APPSUMO_POPUP_LAST_SHOWN_KEY, String(Date.now()));
  } catch {
    // Ignore localStorage errors
  }
};

/**
 * Returns true if an interruptive AppSumo popup has already opened in this browser session.
 */
export const hasClaimedSessionInterruption = (): boolean => {
  try {
    return sessionStorage.getItem(APPSUMO_SESSION_INTERRUPTION_KEY) === '1';
  } catch {
    return false;
  }
};

/**
 * Marks that an interruptive AppSumo popup has opened in this browser session.
 */
export const claimSessionInterruption = (): void => {
  try {
    sessionStorage.setItem(APPSUMO_SESSION_INTERRUPTION_KEY, '1');
  } catch {
    // Ignore sessionStorage errors
  }
};

let pendingLifecycleSelection: { done: Promise<void>; settle: () => void } | null = null;

/**
 * Holds back the AppSumo popup while a higher-priority lifecycle modal may still claim
 * the session. Call the returned function once that choice has been made.
 */
export const beginLifecycleSelection = (): (() => void) => {
  let resolve: () => void = () => {};
  const done = new Promise<void>(r => {
    resolve = r;
  });
  const settle = () => {
    if (pendingLifecycleSelection?.done === done) pendingLifecycleSelection = null;
    resolve();
  };
  pendingLifecycleSelection = { done, settle };
  return settle;
};

export const settleLifecycleSelection = (): void => pendingLifecycleSelection?.settle();

export const getPendingLifecycleSelection = (): Promise<void> | null =>
  pendingLifecycleSelection?.done ?? null;

/**
 * Dispatches a business-intent trigger to open the AppSumo upgrade popup even within
 * the 7-day passive cooldown, while still respecting the 1-interruption-per-session cap.
 */
export const triggerAppSumoIntentPopup = (source: string): void => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<AppSumoIntentEventDetail>(APPSUMO_INTENT_POPUP_EVENT, {
      detail: { source },
    })
  );
};
