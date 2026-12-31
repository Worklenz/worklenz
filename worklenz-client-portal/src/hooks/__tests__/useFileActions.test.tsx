import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { I18nextProvider } from 'react-i18next';
import { ConfigProvider } from 'antd';
import AntdApp from 'antd/es/app';
import type { ReactNode } from 'react';
import i18n from '@/i18n';
import authReducer from '@/store/slices/authSlice';
import { clientPortalApi } from '@/store/api';
import '@/store/api-v2';
import { enableMock } from '@/test/renderPortal';
import { resetMockState } from '@/test/fakeApi/handlers';
import { resetScenario } from '@/test/fakeApi/scenario';
import { mockSession } from '@/test/fakeApi/session';
import { isPreviewableFile, useFileAccess } from '../useFileActions';

const createWrapper = () => {
  const initialAuth = authReducer(undefined, { type: '@@init' });
  const session = mockSession();
  const store = configureStore({
    preloadedState: {
      auth: { ...initialAuth, isAuthenticated: true, isLoading: false, token: session.token, user: session.user },
    },
    reducer: { auth: authReducer, [clientPortalApi.reducerPath]: clientPortalApi.reducer },
    middleware: getDefault => getDefault().concat(clientPortalApi.middleware),
  });
  return ({ children }: { children: ReactNode }) => (
    <Provider store={store}>
      <I18nextProvider i18n={i18n}>
        <ConfigProvider>
          <AntdApp>{children}</AntdApp>
        </ConfigProvider>
      </I18nextProvider>
    </Provider>
  );
};

describe('isPreviewableFile', () => {
  it('allows safe inline browser types and rejects SVG, HTML, XML and unknown types', () => {
    for (const name of ['Report.pdf', 'photo.PNG', 'pic.jpg', 'pic.jpeg', 'anim.gif', 'hero.webp', 'clip.mp4', 'clip.webm', 'audio.mp3', 'sound.wav', 'readme.txt']) {
      expect(isPreviewableFile(name)).toBe(true);
    }
    for (const name of ['logo.svg', 'page.html', 'page.htm', 'feed.xml', 'Wireframe.fig', 'brief.docx', 'noext']) {
      expect(isPreviewableFile(name)).toBe(false);
    }
  });
});

describe('useFileAccess', () => {
  const originalOpen = window.open;

  beforeEach(() => {
    enableMock();
    resetMockState();
    resetScenario();
  });

  afterEach(() => {
    window.open = originalOpen;
    vi.restoreAllMocks();
  });

  it('opens a preview tab synchronously before the async access request to avoid popup blockers', async () => {
    const replace = vi.fn();
    const close = vi.fn();
    const tab = { opener: window, closed: false, location: { replace }, close } as unknown as Window;
    const openSpy = vi.fn(() => tab);
    window.open = openSpy;

    const { result } = renderHook(() => useFileAccess(), { wrapper: createWrapper() });

    let ok = false;
    await act(async () => {
      ok = await result.current.openFile({ id: 'f1', name: 'Brand Guidelines.pdf' }, 'preview', 2);
    });

    expect(ok).toBe(true);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith('about:blank', '_blank');
    expect(tab.opener).toBeNull();
    expect(replace).toHaveBeenCalledWith('https://files.test/file/f1');
    expect(close).not.toHaveBeenCalled();
  });

  it('closes the pre-opened preview tab when file access fails', async () => {
    const close = vi.fn();
    const tab = { opener: window, closed: false, location: { replace: vi.fn() }, close } as unknown as Window;
    window.open = vi.fn(() => tab);

    const { result } = renderHook(() => useFileAccess(), { wrapper: createWrapper() });

    let ok = true;
    await act(async () => {
      ok = await result.current.openFile({ id: 'missing-id', name: 'missing.pdf' }, 'preview');
    });

    expect(ok).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('reports a blocked pop-up for a preview without trying a second one', async () => {
    const openSpy = vi.fn(() => null);
    window.open = openSpy;
    const { result } = renderHook(() => useFileAccess(), { wrapper: createWrapper() });

    let ok = true;
    await act(async () => {
      ok = await result.current.openFile({ id: 'f1', name: 'Brand Guidelines.pdf' }, 'preview');
    });

    expect(ok).toBe(false);
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it('starts a download once, although window.open returns null with noopener', async () => {
    const navigationErrors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const openSpy = vi.fn(() => null);
    window.open = openSpy;
    const { result } = renderHook(() => useFileAccess(), { wrapper: createWrapper() });

    let ok = false;
    await act(async () => {
      ok = await result.current.openFile({ id: 'f1', name: 'Brand Guidelines.pdf' }, 'download');
    });

    expect(ok).toBe(true);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith('https://files.test/file/f1', '_blank', 'noopener,noreferrer');
    // jsdom reports a real navigation as "not implemented" on console.error.
    expect(navigationErrors).not.toHaveBeenCalled();
  });
});
