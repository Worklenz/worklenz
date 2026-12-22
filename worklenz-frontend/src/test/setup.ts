import '@testing-library/jest-dom';
import { expect, vi } from 'vitest';
import * as axeMatchers from 'vitest-axe/matchers';
import { unstableSetRender } from 'antd/es';
import { createRoot } from 'react-dom/client';

// Adds toHaveNoViolations() for the per-screen accessibility checks.
expect.extend(axeMatchers);

// Temporary: antd 5 static methods (Modal.confirm, message.*) need a React 19 render hook.
// Mirrors @ant-design/v5-patch-for-react-19, but on the 'antd/es' instance the app imports
// (the patch's bare 'antd' import resolves to the CJS build under vitest). Drop with antd 6.
unstableSetRender((node, container) => {
  const target = container as HTMLElement & { _reactRoot?: ReturnType<typeof createRoot> };
  target._reactRoot ||= createRoot(target);
  const root = target._reactRoot;
  root.render(node);
  return async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
    root.unmount();
  };
});

// Mock environment variables
Object.defineProperty(process, 'env', {
  value: {
    NODE_ENV: 'test',
    VITE_API_URL: 'http://localhost:3000',
    VITE_ENABLE_GOOGLE_LOGIN: 'true',
    VITE_ENABLE_RECAPTCHA: 'false',
    VITE_RECAPTCHA_SITE_KEY: 'test-site-key',
  },
});

// Mock window.matchMedia
const createMatchMedia = (query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
});

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  configurable: true,
  value: (query: string) => createMatchMedia(query),
});

// Mock IntersectionObserver (class-based so `new` works under vitest 4)
global.IntersectionObserver = class {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  takeRecords = vi.fn();
  root = null;
  rootMargin = '';
  thresholds = [];
} as unknown as typeof IntersectionObserver;

// Mock ResizeObserver (class-based so `new` works under vitest 4)
global.ResizeObserver = class {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
} as unknown as typeof ResizeObserver;

// Mock window.getSelection
Object.defineProperty(window, 'getSelection', {
  writable: true,
  value: vi.fn().mockImplementation(() => ({
    rangeCount: 0,
    getRangeAt: vi.fn(),
    removeAllRanges: vi.fn(),
  })),
});

// Mock localStorage
const createStorageMock = () => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = String(value);
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
};

const localStorageMock = createStorageMock();
vi.stubGlobal('localStorage', localStorageMock);

// Mock sessionStorage
const sessionStorageMock = createStorageMock();
vi.stubGlobal('sessionStorage', sessionStorageMock);

// Suppress console warnings during tests
const originalConsoleWarn = console.warn;
console.warn = (...args) => {
  // Suppress specific warnings that are not relevant for tests
  if (
    args[0]?.includes?.('React Router Future Flag Warning') ||
    args[0]?.includes?.('validateDOMNesting')
  ) {
    return;
  }
  originalConsoleWarn(...args);
};
