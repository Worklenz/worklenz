import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderPortal } from '@/test/renderPortal';
import * as apiV2 from '@/store/api-v2';
import DashboardPage from '@/pages/v2/DashboardPage';
import {
  INSTALL_BANNER_DISMISSED_KEY,
  resetInstallPromptStateForTests,
  type BeforeInstallPromptEvent,
} from '../useInstallPrompt';

const setViewport = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  window.dispatchEvent(new Event('resize'));
};

describe('Home page and install prompt', () => {
  const originalWidth = window.innerWidth;
  const originalMatchMedia = window.matchMedia;
  const originalUserAgent = navigator.userAgent;

  beforeEach(() => {
    localStorage.clear();
    resetInstallPromptStateForTests();
    setViewport(390);
  });

  afterEach(() => {
    setViewport(originalWidth);
    window.matchMedia = originalMatchMedia;
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: originalUserAgent });
    vi.restoreAllMocks();
  });

  it('shows Needs your decision above a simple projects list on phone without duplicating the widget stack', async () => {
    const { container } = renderPortal(<DashboardPage />);
    expect(await screen.findByText('Needs your decision')).toBeInTheDocument();
    expect(await screen.findByText('Approve homepage wireframe v3')).toBeInTheDocument();

    const projectsSection = screen.getByRole('region', { name: 'Your projects' });
    expect(within(projectsSection).getByText('Brandbase Website Relaunch')).toBeInTheDocument();
    expect(within(projectsSection).getByText('54% done')).toBeInTheDocument();
    expect(container.querySelector('.dashboard-stack')).not.toBeInTheDocument();
    expect(container.querySelector('.react-grid-layout')).not.toBeInTheDocument();
  });

  it('shows a calm caught-up card when nothing needs attention', async () => {
    const emptyResult = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    vi.spyOn(apiV2, 'useGetApprovalsQuery').mockReturnValue(emptyResult as unknown as ReturnType<typeof apiV2.useGetApprovalsQuery>);
    vi.spyOn(apiV2, 'useGetChangeRequestsQuery').mockReturnValue(emptyResult as unknown as ReturnType<typeof apiV2.useGetChangeRequestsQuery>);
    vi.spyOn(apiV2, 'useGetThreadsQuery').mockReturnValue(emptyResult as unknown as ReturnType<typeof apiV2.useGetThreadsQuery>);

    renderPortal(<DashboardPage />);
    expect(await screen.findByText("You're all caught up")).toBeInTheDocument();
  });

  it('never shows all caught up when any decision source failed to load', async () => {
    const emptyResult = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    const failedResult = { data: undefined, isLoading: false, isError: true, refetch: vi.fn() };
    vi.spyOn(apiV2, 'useGetApprovalsQuery').mockReturnValue(failedResult as unknown as ReturnType<typeof apiV2.useGetApprovalsQuery>);
    vi.spyOn(apiV2, 'useGetChangeRequestsQuery').mockReturnValue(emptyResult as unknown as ReturnType<typeof apiV2.useGetChangeRequestsQuery>);
    vi.spyOn(apiV2, 'useGetThreadsQuery').mockReturnValue(emptyResult as unknown as ReturnType<typeof apiV2.useGetThreadsQuery>);

    renderPortal(<DashboardPage />);
    expect(await screen.findByText('Some items could not be loaded.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByText("You're all caught up")).not.toBeInTheDocument();
  });

  it('shows awaiting approvals neutrally for someone who cannot approve', async () => {
    renderPortal(<DashboardPage />, { scenario: { userId: 'u-sam' } });
    const title = await screen.findByText('Approve homepage wireframe v3');
    const row = title.closest('button');
    expect(row).not.toBeNull();
    expect(within(row!).getByText('Awaiting approval')).toBeInTheDocument();
    expect(within(row!).queryByText('Approve')).not.toBeInTheDocument();
  });

  it('shows Waiting on your team when only non-actionable awaiting approvals exist', async () => {
    vi.spyOn(apiV2, 'useGetApprovalsQuery').mockReturnValue({
      data: [
        {
          id: 'ap-ro',
          ref_no: 'AP-0001',
          project_id: 'p1',
          project_name: 'Alpha',
          title: 'Sign off copy',
          status: 'awaiting',
          revision: 1,
          linked_item: { type: 'file', name: 'Copy.pdf', task_key: null, file_version: 1, description: null, available: true },
          instructions: '',
          due_date: '2026-06-10',
          is_overdue: false,
          can_decide: false,
          decision: null,
          approver_name: 'Alex Chen',
        },
      ],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof apiV2.useGetApprovalsQuery>);
    const emptyResult = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    vi.spyOn(apiV2, 'useGetChangeRequestsQuery').mockReturnValue(emptyResult as unknown as ReturnType<typeof apiV2.useGetChangeRequestsQuery>);
    vi.spyOn(apiV2, 'useGetThreadsQuery').mockReturnValue(emptyResult as unknown as ReturnType<typeof apiV2.useGetThreadsQuery>);

    renderPortal(<DashboardPage />, { scenario: { userId: 'u-sam' } });
    expect(await screen.findByText('Waiting on your team')).toBeInTheDocument();
    expect(screen.getByText('Waiting for Alex Chen')).toBeInTheDocument();
    expect(screen.queryByText('Needs your decision')).not.toBeInTheDocument();
  });

  it('shows and dismisses the install banner on phone, remembering dismissal, with no mention of alerts', async () => {
    const { unmount } = renderPortal(<DashboardPage />);
    const banner = await screen.findByRole('region', { name: 'Add to your home screen' });
    expect(within(banner).getByText('Open it like an app, straight from your home screen.')).toBeInTheDocument();
    expect(banner.textContent?.toLowerCase()).not.toContain('alert');

    await userEvent.click(within(banner).getByRole('button', { name: 'Dismiss install banner' }));
    expect(localStorage.getItem(INSTALL_BANNER_DISMISSED_KEY)).toBe('true');
    expect(screen.queryByRole('region', { name: 'Add to your home screen' })).not.toBeInTheDocument();
    unmount();

    resetInstallPromptStateForTests();
    renderPortal(<DashboardPage />);
    await screen.findByText('Needs your decision');
    expect(screen.queryByRole('region', { name: 'Add to your home screen' })).not.toBeInTheDocument();
  });

  it('never shows the install banner when already running standalone', async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('display-mode: standalone'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    renderPortal(<DashboardPage />);
    await screen.findByText('Needs your decision');
    expect(screen.queryByRole('region', { name: 'Add to your home screen' })).not.toBeInTheDocument();
  });

  it('shows the Install app button on Chromium when beforeinstallprompt fires', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36',
    });

    const promptMock = vi.fn().mockResolvedValue(undefined);
    const installEvent = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: promptMock,
      userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    }) as BeforeInstallPromptEvent;

    renderPortal(<DashboardPage />);
    act(() => {
      window.dispatchEvent(installEvent);
    });

    const banner = await screen.findByRole('region', { name: 'Add to your home screen' });
    await userEvent.click(within(banner).getByRole('button', { name: 'Add' }));
    const installBtn = await screen.findByRole('button', { name: 'Install app' });
    await userEvent.click(installBtn);
    expect(promptMock).toHaveBeenCalledTimes(1);
  });

  it('shows 3 steps for iPhone Safari without mentioning alerts', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
    });

    renderPortal(<DashboardPage />);
    const banner = await screen.findByRole('region', { name: 'Add to your home screen' });
    await userEvent.click(within(banner).getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('On iPhone Safari:')).toBeInTheDocument();
    expect(screen.getByText('Tap the Share button.')).toBeInTheDocument();
    expect(screen.getByText('Choose Add to Home Screen.')).toBeInTheDocument();
    expect(screen.getByText('Tap Add.')).toBeInTheDocument();
  });
});
