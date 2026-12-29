import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';

const state = vi.hoisted(() => ({ notifications: [] as unknown[] }));

vi.mock('react-i18next', async importOriginal => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (select: (root: unknown) => unknown) =>
    select({
      notificationReducer: {
        isDrawerOpen: true,
        notificationType: 'Unread',
        notifications: state.notifications,
        invitations: [],
      },
    }),
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => () => Promise.resolve() }));
vi.mock('@/socket/socketContext', () => ({
  useSocket: () => ({ socket: null, connected: false }),
}));
vi.mock('@/api/settings/profile/profile-settings.api.service', () => ({
  profileSettingsApiService: { getNotificationSettings: async () => ({ done: false }) },
}));
vi.mock('@/api/notifications/notifications.api.service', () => ({
  notificationsApiService: { updateNotification: async () => ({ done: false }) },
}));
vi.mock('@/services/auth/auth.service', () => ({
  createAuthService: () => ({ isOwnerOrAdmin: () => false }),
}));
vi.mock('@/utils/session-helper', () => ({ getUserSession: () => ({ team_id: 'team-1' }) }));

import NotificationDrawer from './notfication-drawer';

afterEach(cleanup);
vi.setConfig({ testTimeout: 30000 });

const Location = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
};

describe('a timesheet notification', () => {
  it.each([
    ['the member to their week', '/worklenz/home/my-timesheet?week=2026-11-14'],
    [
      'an approver to the review drawer of that week',
      '/worklenz/home/my-timesheet?tab=approvals&week=2026-11-14&open=ts-1',
    ],
  ])('takes %s', async (_who, url) => {
    state.notifications = [
      {
        id: 'n1',
        team: 'Team A',
        team_id: 'team-1',
        message: 'A timesheet changed',
        url,
        created_at: '2026-11-20T10:00:00Z',
      },
    ];
    render(
      <MemoryRouter initialEntries={['/worklenz/home']}>
        <NotificationDrawer />
        <Location />
      </MemoryRouter>
    );

    await userEvent.click(screen.getByText('A timesheet changed'));

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(url));
  });
});
