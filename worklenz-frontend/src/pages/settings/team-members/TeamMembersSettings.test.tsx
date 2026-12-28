import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TeamMembersSettings from './TeamMembersSettings';

const { getMembers } = vi.hoisted(() => ({ getMembers: vi.fn() }));

vi.mock('@/api/team-members/teamMembers.api.service', () => ({
  teamMembersApiService: { get: getMembers },
}));
vi.mock('@/api/settings/departments/departments.api.service', () => ({
  departmentsApiService: {
    getDepartments: vi.fn().mockResolvedValue({
      done: true,
      body: { data: [{ id: 'dep-1', name: 'Engineering' }] },
    }),
  },
}));
vi.mock('@/api/settings/practices/practices.api.service', () => ({
  practicesApiService: {
    getPractices: vi.fn().mockResolvedValue({ done: true, body: { data: [] } }),
  },
}));
vi.mock('react-i18next', () => {
  const t = (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key;
  return { useTranslation: () => ({ t }) };
});
vi.mock('@/hooks/useAppDispatch', () => {
  const dispatch = vi.fn();
  return { useAppDispatch: () => dispatch };
});
vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({ memberReducer: {}, adminCenterReducer: {}, themeReducer: {} }),
}));
vi.mock('@/hooks/useAuth', () => {
  const session = { role_name: 'Owner', owner: true };
  return { useAuthService: () => ({ getCurrentSession: () => session }) };
});
vi.mock('@/hooks/useDoumentTItle', () => ({ useDocumentTitle: vi.fn() }));
vi.mock('@/hooks/useAppSumoTracking', () => ({
  useAppSumoTracking: () => ({ trackAppSumoEvent: vi.fn() }),
}));
vi.mock('@/socket/socketContext', () => ({ useSocket: () => ({ socket: null }) }));
vi.mock('@/features/admin-center/admin-center.slice', () => ({
  fetchBillingInfo: vi.fn(),
  toggleUpgradeModal: vi.fn(),
}));
vi.mock('@/components/settings/update-member-drawer', () => ({ default: () => null }));
vi.mock('@/components/settings/bulk-assign-manager-drawer', () => ({
  BulkAssignManagerDrawer: () => null,
}));
vi.mock('@/components/settings/bulk-assign-organization-drawer', () => ({
  BulkAssignOrganizationDrawer: () => null,
}));
vi.mock('@/components/schedule/task-timeline/TimeOffCalendar', () => ({ default: () => null }));
vi.mock('@/components/common/seat-limit-modal/SeatLimitModal', () => ({
  SeatLimitModal: () => null,
}));
vi.mock('@components/PinRouteToNavbarButton', () => ({ default: () => null }));

const lastCall = () => getMembers.mock.calls[getMembers.mock.calls.length - 1];

const renderPage = (url = '/') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <TeamMembersSettings />
    </MemoryRouter>
  );

describe('TeamMembersSettings', () => {
  beforeEach(() => {
    localStorage.clear();
    getMembers.mockReset().mockResolvedValue({
      done: true,
      body: {
        total: 1,
        data: [
          {
            id: 'm1',
            name: 'Sara Silva',
            email: 'sara@example.com',
            job_title: 'Tech Lead',
            department_name: 'Engineering',
            practice_name: 'Cloud',
            role_name: 'Member',
            active: true,
          },
        ],
      },
    });
  });

  it('shows department, practice and the merged member details', async () => {
    renderPage();

    expect(await screen.findByText('sara@example.com · Tech Lead')).toBeTruthy();
    expect(screen.getByText('Engineering')).toBeTruthy();
    expect(screen.getByText('Cloud')).toBeTruthy();
  });

  it('applies filters from the URL and clears them', async () => {
    renderPage('/?department=dep-1,unassigned&status=active');

    await waitFor(() =>
      expect(lastCall()[6]).toEqual({
        department: ['dep-1', 'unassigned'],
        status: ['active'],
      })
    );

    fireEvent.click(screen.getByRole('button', { name: /Filter/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }));

    await waitFor(() => expect(lastCall()[6]).toEqual({}));
  });

  it('drops the selection when the filters change', async () => {
    renderPage('/?status=active');
    await screen.findByText('Cloud');
    const rowCheckbox = () => document.querySelector<HTMLInputElement>('input[name="Sara Silva"]')!;
    fireEvent.click(rowCheckbox());
    expect(rowCheckbox().checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Filter/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }));

    await waitFor(() => expect(rowCheckbox().checked).toBe(false));
  });

  it('drops the selection when searching', async () => {
    renderPage();
    await screen.findByText('Cloud');
    const rowCheckbox = () => document.querySelector<HTMLInputElement>('input[name="Sara Silva"]')!;
    fireEvent.click(rowCheckbox());
    expect(rowCheckbox().checked).toBe(true);

    fireEvent.change(screen.getByRole('textbox', { name: 'Search by name or email' }), {
      target: { value: 'nim' },
    });

    await waitFor(() => expect(rowCheckbox().checked).toBe(false));
  });

  it('searches from the first page', async () => {
    renderPage();
    await screen.findByText('Cloud');

    fireEvent.change(screen.getByPlaceholderText('Search by name or email'), {
      target: { value: 'sara' },
    });

    await waitFor(() => expect(lastCall()[4]).toBe('sara'));
    expect(lastCall()[0]).toBe(1);
  });

  it('shows an error alert instead of stale rows when filtering fails, and retries', async () => {
    renderPage();
    expect(await screen.findByText('Engineering')).toBeTruthy();

    const rowCheckbox = document.querySelector<HTMLInputElement>('input[name="Sara Silva"]')!;
    fireEvent.click(rowCheckbox);
    expect(screen.getByRole('button', { name: /Assign Practice \(1\)/ })).toBeTruthy();

    getMembers.mockRejectedValueOnce(new Error('ERR_NETWORK'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh member list' }));

    expect(
      await screen.findByText('Failed to load team members. Please try again.')
    ).toBeTruthy();
    expect(screen.queryByText('Engineering')).toBeNull();
    expect(screen.queryByRole('button', { name: /Assign Practice/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Engineering')).toBeTruthy();
  });
});
