import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderPortal } from '@/test/renderPortal';
import AccountPage from '@/pages/v2/AccountPage';
import { STEP_UP_REQUIRED_EVENT } from '@/utils/stepUp';

describe('SignedInDevices (AccountPage)', () => {
  it('lists devices with sign-in method and "This device" marker, and signs out another device', async () => {
    renderPortal(<AccountPage />, { path: '/account/:tab?', route: '/account/devices' });

    expect(await screen.findByText('Chrome on Linux')).toBeInTheDocument();
    expect(screen.getByText('Safari on iPhone')).toBeInTheDocument();
    expect(screen.getByText('Email code')).toBeInTheDocument();
    expect(screen.getByText('Shared link')).toBeInTheDocument();
    expect(screen.getByText('This device')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Sign out Safari on iPhone' }));
    const confirmButtons = await screen.findAllByRole('button', { name: 'Sign out' });
    await userEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => expect(screen.queryByText('Safari on iPhone')).not.toBeInTheDocument());
    expect(screen.getByText('Chrome on Linux')).toBeInTheDocument();
  });

  it('signs out all devices and returns to sign-in', async () => {
    const { store } = renderPortal(<AccountPage />, { path: '/account/:tab?', route: '/account/devices' });
    expect(await screen.findByText('Chrome on Linux')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Sign out all devices' }));
    const confirmButtons = await screen.findAllByRole('button', { name: 'Sign out all devices' });
    await userEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/auth/login'));
    expect(store.getState().auth.isAuthenticated).toBe(false);
  });

  it('raises STEP_UP_REQUIRED when a link session tries to sign out another device', async () => {
    const stepUpListener = vi.fn();
    window.addEventListener(STEP_UP_REQUIRED_EVENT, stepUpListener);

    // Directly test DELETE /sessions/sess-mobile in a link session through the real RTK baseQuery.
    const { store } = renderPortal(<AccountPage />, {
      path: '/account/:tab?',
      route: '/account/devices',
      scenario: { authMethod: 'link' },
    });
    expect(await screen.findByText('Chrome on Linux')).toBeInTheDocument();
    // A link session only sees itself in GET /sessions.
    expect(screen.queryByText('Safari on iPhone')).not.toBeInTheDocument();

    const { clientPortalV2Api } = await import('@/store/api-v2');
    await store.dispatch(clientPortalV2Api.endpoints.deleteSession.initiate('sess-mobile'));
    expect(stepUpListener).toHaveBeenCalledTimes(1);
    window.removeEventListener(STEP_UP_REQUIRED_EVENT, stepUpListener);
  });
});
