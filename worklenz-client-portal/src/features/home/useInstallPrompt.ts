import { createContext, useSyncExternalStore } from 'react';

/** True inside ClientLayout, which hosts a single shared InstallSheet for the whole app. */
export const InstallSheetHostContext = createContext(false);

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

declare global {
  interface Window {
    __portalInstallPrompt?: BeforeInstallPromptEvent | null;
  }
  interface Navigator {
    standalone?: boolean;
  }
}

export type InstallPlatform = 'ios-safari' | 'chromium' | 'other';

export const INSTALL_BANNER_DISMISSED_KEY = 'worklenz.clientportal.installBannerDismissed';

interface InstallStoreState {
  deferredPrompt: BeforeInstallPromptEvent | null;
  installed: boolean;
  dismissed: boolean;
  sheetOpen: boolean;
}

const listeners = new Set<() => void>();

const readDismissed = (): boolean => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(INSTALL_BANNER_DISMISSED_KEY) === 'true';
  } catch {
    return false;
  }
};

let state: InstallStoreState = {
  deferredPrompt: typeof window !== 'undefined' ? (window.__portalInstallPrompt ?? null) : null,
  installed: false,
  dismissed: readDismissed(),
  sheetOpen: false,
};

let listenersAttached = false;

const emit = () => {
  listeners.forEach(listener => listener());
};

const setState = (patch: Partial<InstallStoreState>) => {
  state = { ...state, ...patch };
  emit();
};

const onBeforeInstallPrompt = (event: Event) => {
  event.preventDefault();
  const promptEvent = event as BeforeInstallPromptEvent;
  if (typeof window !== 'undefined') {
    window.__portalInstallPrompt = promptEvent;
  }
  setState({ deferredPrompt: promptEvent });
};

const onAppInstalled = () => {
  if (typeof window !== 'undefined') {
    window.__portalInstallPrompt = null;
  }
  setState({ deferredPrompt: null, installed: true, sheetOpen: false });
};

const ensureWindowListeners = () => {
  if (listenersAttached || typeof window === 'undefined') return;
  listenersAttached = true;
  if (window.__portalInstallPrompt && !state.deferredPrompt) {
    state = { ...state, deferredPrompt: window.__portalInstallPrompt };
  }
  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
  window.addEventListener('appinstalled', onAppInstalled);
};

const subscribe = (listener: () => void): (() => void) => {
  ensureWindowListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = (): InstallStoreState => {
  if (typeof window !== 'undefined' && window.__portalInstallPrompt && !state.deferredPrompt) {
    state = { ...state, deferredPrompt: window.__portalInstallPrompt };
  }
  return state;
};

/** Checks whether the app is already running as an installed standalone PWA. */
export const detectStandalone = (): boolean => {
  if (typeof window === 'undefined') return false;
  const mediaMatches = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  return Boolean(mediaMatches || window.navigator?.standalone === true);
};

/** Identifies iOS Safari vs Chromium (which can fire beforeinstallprompt) vs other browsers. */
export const detectInstallPlatform = (): InstallPlatform => {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome/.test(ua);
  if (isIOS && isSafari) return 'ios-safari';
  if (/Chrome|Chromium|Edg|Android/.test(ua) && !/Firefox|FxiOS/.test(ua)) return 'chromium';
  return 'other';
};

/** Test helper to reset the module store between tests. */
export const resetInstallPromptStateForTests = () => {
  if (typeof window !== 'undefined') {
    window.__portalInstallPrompt = null;
  }
  state = {
    deferredPrompt: null,
    installed: false,
    dismissed: readDismissed(),
    sheetOpen: false,
  };
  emit();
};

export interface InstallPromptController {
  isStandalone: boolean;
  isDismissed: boolean;
  canPrompt: boolean;
  platform: InstallPlatform;
  shouldShowBanner: boolean;
  isSheetOpen: boolean;
  openSheet: () => void;
  closeSheet: () => void;
  dismissBanner: () => void;
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
}

export const useInstallPrompt = (): InstallPromptController => {
  ensureWindowListeners();
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const isStandalone = snapshot.installed || detectStandalone();
  const platform = detectInstallPlatform();
  // Sync dismissed from storage in case it changed externally (e.g., cleared between tests).
  const isDismissed = snapshot.dismissed;

  const dismissBanner = () => {
    try {
      localStorage.setItem(INSTALL_BANNER_DISMISSED_KEY, 'true');
    } catch {
      // Blocked storage: still dismiss for this session.
    }
    setState({ dismissed: true });
  };

  const openSheet = () => {
    setState({ sheetOpen: true });
  };

  const closeSheet = () => {
    setState({ sheetOpen: false });
  };

  const promptInstall = async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    const promptEvent = state.deferredPrompt;
    if (!promptEvent) return 'unavailable';
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (typeof window !== 'undefined') {
      window.__portalInstallPrompt = null;
    }
    if (outcome === 'accepted') {
      setState({ deferredPrompt: null, installed: true, sheetOpen: false });
    } else {
      setState({ deferredPrompt: null });
    }
    return outcome;
  };

  return {
    isStandalone,
    isDismissed,
    canPrompt: Boolean(snapshot.deferredPrompt),
    platform,
    shouldShowBanner: !isStandalone && !isDismissed,
    isSheetOpen: snapshot.sheetOpen && !isStandalone,
    openSheet,
    closeSheet,
    dismissBanner,
    promptInstall,
  };
};
