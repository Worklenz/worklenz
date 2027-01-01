import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? '').replace(/{{(\w+)}}/g, (_match, name: string) =>
        String(options?.[name] ?? '')
      ),
  }),
}));

const state = vi.hoisted(() => ({
  isAdmin: true,
  query: {} as Record<string, unknown>,
  save: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/components/client-portal/v2/portal-staff-access', () => ({
  useIsPortalAdmin: () => state.isAdmin,
}));
vi.mock('@/api/client-portal/portal-access-api', () => ({
  useGetClientSectionsQuery: () => state.query,
  useSaveClientSectionsMutation: () => [
    (args: unknown) => ({ unwrap: async () => state.save(args) }),
    { isLoading: false },
  ],
}));
vi.mock('@/components/client-portal/v2', () => ({ PortalLoader: () => <div>Loading</div> }));
vi.mock('@/shared/antd-imports', async importOriginal => {
  const actual = await importOriginal<typeof import('@/shared/antd-imports')>();
  return { ...actual, message: { success: vi.fn(), error: state.error } };
});

import { ClientSectionsPanel } from './ClientSectionsPanel';

const show = () =>
  render(
    <MemoryRouter>
      <ClientSectionsPanel organizationId="org-1" />
    </MemoryRouter>
  );
const choose = async (section: string, option: string) => {
  await userEvent.click(screen.getByRole('combobox', { name: section }));
  const options = await screen.findAllByText(option);
  await userEvent.click(options[options.length - 1]);
};

beforeEach(() => {
  vi.clearAllMocks();
  state.isAdmin = true;
  state.query = {
    currentData: {
      body: {
        workspace: { progress: true, tasks: true, files: false, invoices: false },
        overrides: { progress: null, tasks: false, files: null, invoices: true },
      },
    },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  };
});

describe('ClientSectionsPanel', () => {
  it("shows each part's setting and saves only the one that changed", async () => {
    show();
    expect(screen.getByText('Workspace default (shown)')).toBeInTheDocument();
    expect(screen.getByText('Workspace default (hidden)')).toBeInTheDocument();

    await choose('Progress and milestones', 'Hide');
    await waitFor(() =>
      expect(state.save).toHaveBeenCalledWith({ organizationId: 'org-1', body: { progress: false } })
    );
    await choose('Tasks', 'Workspace default (shown)');
    await waitFor(() =>
      expect(state.save).toHaveBeenLastCalledWith({ organizationId: 'org-1', body: { tasks: null } })
    );
  });

  it('says when a change could not be saved', async () => {
    state.save.mockRejectedValueOnce(new Error('down'));
    show();
    await choose('Files', 'Show');
    await waitFor(() => expect(state.error).toHaveBeenCalled());
  });

  it('only tells an account owner what the client sees', () => {
    state.isAdmin = false;
    show();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getAllByText('Shown')).toHaveLength(2);
    expect(screen.getAllByText('Hidden')).toHaveLength(2);
    expect(screen.getByText('Only an Owner or Admin can change this.')).toBeInTheDocument();
  });

  it('offers a retry when it cannot be loaded', async () => {
    const refetch = vi.fn();
    state.query = { isLoading: false, isFetching: false, isError: true, refetch };
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
  });
});
