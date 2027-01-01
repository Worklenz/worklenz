import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { renderPortal } from '@/test/renderPortal';
import { resetInstallPromptStateForTests } from '@/features/home';
import ClientLayout from '../ClientLayout';

const setViewport = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  window.dispatchEvent(new Event('resize'));
};

const inLayout = (route = '/dashboard', scenario = {}) =>
  renderPortal(
    <Routes>
      <Route element={<ClientLayout />}>
        <Route path="/dashboard" element={<div>home page</div>} />
        <Route path="/projects" element={<div>projects page</div>} />
        <Route path="/approvals" element={<div>approvals page</div>} />
        <Route path="/change-requests" element={<div>requests page</div>} />
        <Route path="/discussions" element={<div>messages page</div>} />
        <Route path="/invoices" element={<div>invoices page</div>} />
        <Route path="/settings" element={<div>settings page</div>} />
        <Route path="/account" element={<div>account page</div>} />
      </Route>
      <Route path="/auth/login" element={<div>login page</div>} />
    </Routes>,
    { path: '/*', route, scenario }
  );

describe('Phone bottom bar and More sheet', () => {
  const originalWidth = window.innerWidth;
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    localStorage.clear();
    resetInstallPromptStateForTests();
    setViewport(390);
  });

  afterEach(() => {
    setViewport(originalWidth);
    window.matchMedia = originalMatchMedia;
    vi.restoreAllMocks();
  });

  it('replaces the left drawer and hamburger button with the fixed bottom bar below 768px', async () => {
    inLayout();
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' });
    ['Home', 'Projects', 'Approvals', 'Messages', 'More'].forEach(label => {
      expect(within(nav).getByText(label)).toBeInTheDocument();
    });
    expect(within(nav).queryByText('Support')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open menu' })).not.toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /Home/ })).toHaveAttribute('aria-current', 'page');
  });

  it('opens More sheet with Requests, Settings, Account, Install app and Sign out, hiding Invoices without billing', async () => {
    inLayout('/dashboard', { invoicesVisible: false });
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' });
    await userEvent.click(within(nav).getByRole('button', { name: /More/ }));

    const moreNav = await screen.findByRole('navigation', { name: 'More navigation' });
    expect(within(moreNav).getByRole('link', { name: /Requests/ })).toBeInTheDocument();
    expect(within(moreNav).getByRole('link', { name: /Settings/ })).toBeInTheDocument();
    expect(within(moreNav).getByRole('link', { name: /Account/ })).toBeInTheDocument();
    expect(within(moreNav).getByRole('button', { name: /Install app/ })).toBeInTheDocument();
    expect(within(moreNav).getByRole('button', { name: /Sign out/ })).toBeInTheDocument();
    expect(within(moreNav).queryByRole('link', { name: /Invoices/ })).not.toBeInTheDocument();
  });

  it('shows Invoices inside More when billing is visible', async () => {
    inLayout('/dashboard', { invoicesVisible: true });
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' });
    await userEvent.click(within(nav).getByRole('button', { name: /More/ }));

    const moreNav = await screen.findByRole('navigation', { name: 'More navigation' });
    expect(await within(moreNav).findByRole('link', { name: /Invoices/ })).toBeInTheDocument();
  });

  it('badges Requests on the More button for a member with a change request awaiting reply', async () => {
    inLayout('/dashboard', { userId: 'u-jamie' });
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' });
    expect(await within(nav).findByRole('button', { name: 'More (1)' })).toBeInTheDocument();
  });

  it('hides Install app inside More when running in standalone mode', async () => {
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

    inLayout();
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' });
    await userEvent.click(within(nav).getByRole('button', { name: /More/ }));

    const moreNav = await screen.findByRole('navigation', { name: 'More navigation' });
    await waitFor(() => expect(within(moreNav).queryByRole('button', { name: /Install app/ })).not.toBeInTheDocument());
  });
});
