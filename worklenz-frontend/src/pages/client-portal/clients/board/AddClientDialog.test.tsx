import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('react-i18next', () => {
  const value = {
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? '').replace(/{{(\w+)}}/g, (_match, name: string) =>
        String(options?.[name] ?? '')
      ),
    i18n: { language: 'en' },
  };
  return { useTranslation: () => value };
});

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  dispatch: vi.fn(),
  addClient: vi.fn(),
  createClient: vi.fn(),
  setOwner: vi.fn(),
  canUse: true,
  messageSuccess: vi.fn(),
  messageError: vi.fn(),
  messageWarning: vi.fn(),
}));

const trigger = (fn: (arg: unknown) => unknown) => (arg: unknown) => {
  const promise = Promise.resolve().then(() => fn(arg));
  return Object.assign(promise, { unwrap: () => promise });
};

vi.mock('react-router-dom', () => ({ useNavigate: () => state.navigate }));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => state.dispatch }));
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({}) }) }));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => state.canUse }));
vi.mock('@/features/clients-portal/clients/clients-slice', () => ({
  toggleAddClientDrawer: () => ({ type: 'toggleAddClientDrawer' }),
}));
vi.mock('@/features/admin-center/admin-center.slice', () => ({
  showUpgradePrompt: () => ({ type: 'showUpgradePrompt' }),
}));
vi.mock('@/api/clients/clients.api.service', () => ({
  clientsApiService: { createClient: state.createClient },
}));
vi.mock('@/api/client-portal/client-portal-api', () => ({
  clientPortalApi: { util: { invalidateTags: () => ({ type: 'invalidateTags' }) } },
}));
vi.mock('@/api/client-portal/portal-access-api', () => ({
  useGetPortalStaffQuery: () => ({
    data: { body: [{ id: 'member-1', name: 'Sam Owner' }] },
    isLoading: false,
  }),
  useAddPortalClientMutation: () => [trigger(state.addClient), {}],
}));
vi.mock('@/api/client-portal/portal-board-api', () => ({
  useSetAccountOwnerMutation: () => [trigger(state.setOwner), {}],
}));
vi.mock('@/components/client-portal/v2', () => ({
  InvitationLinkModal: ({ link, onClose }: { link: string; onClose: () => void }) => (
    <button onClick={onClose}>{link}</button>
  ),
  isValidEmailAddress: (value: string) => /^\S+@\S+\.\S+$/.test(value),
}));
vi.mock('@/shared/antd-imports', async importOriginal => {
  const actual = await importOriginal<typeof import('@/shared/antd-imports')>();
  return {
    ...actual,
    message: {
      success: state.messageSuccess,
      error: state.messageError,
      warning: state.messageWarning,
    },
  };
});

import { AddClientDialog } from './AddClientDialog';

const onClose = vi.fn();
const renderDialog = () => render(<AddClientDialog open onClose={onClose} />);
const type = (label: string | RegExp, value: string) =>
  userEvent.type(screen.getByLabelText(label), value);
const submit = () => userEvent.click(screen.getByRole('button', { name: 'Create client' }));

const added = (invite: Record<string, unknown> = {}) => ({
  body: {
    organization: { id: 'client-9' },
    user: { email: 'pat@example.com' },
    invite: { requested: false, email_sent: false, link: null, ...invite },
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  state.canUse = true;
  state.createClient.mockResolvedValue({ done: true, body: { id: 'client-7' } });
  state.addClient.mockResolvedValue(added());
  state.setOwner.mockResolvedValue({});
});

describe('AddClientDialog', () => {
  it('requires only the company name', async () => {
    renderDialog();
    await submit();
    expect(await screen.findByText('Enter the company name.')).toBeInTheDocument();
    expect(state.createClient).not.toHaveBeenCalled();

    await type('Company name', 'Example Co');
    await submit();

    await waitFor(() => expect(state.createClient).toHaveBeenCalledWith({ name: 'Example Co' }));
    expect(state.addClient).not.toHaveBeenCalled();
    expect(state.setOwner).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith('/worklenz/client-portal/clients/client-7')
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('saves the account owner of a client added by name only', async () => {
    renderDialog();
    await type('Company name', 'Example Co');
    await userEvent.click(screen.getByRole('combobox', { name: 'Account owner' }));
    await userEvent.click(await screen.findByTitle('Sam Owner'));
    await submit();

    await waitFor(() =>
      expect(state.setOwner).toHaveBeenCalledWith({
        organizationId: 'client-7',
        team_member_id: 'member-1',
      })
    );
  });

  it('creates the organization with its main contact through the add-client endpoint', async () => {
    renderDialog();
    await type('Company name', 'Example Co');
    await type('Main contact', 'Pat Van Person');
    await type('Email', 'pat@example.com');
    await type(/WhatsApp number/, '+1 555 0100');
    await submit();

    await waitFor(() =>
      expect(state.addClient).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'new_organization',
          organization_name: 'Example Co',
          first_name: 'Pat',
          last_name: 'Van Person',
          email: 'pat@example.com',
          phone: '+1 555 0100',
          project_ids: [],
          send_invitation: false,
        })
      )
    );
    expect(state.createClient).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith('/worklenz/client-portal/clients/client-9')
    );
  });

  it('asks for a name and email before inviting', async () => {
    renderDialog();
    await type('Company name', 'Example Co');
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Invite the main contact to the client portal now' })
    );
    await submit();

    expect(await screen.findByText('Enter the contact’s name.')).toBeInTheDocument();
    expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument();
    expect(state.addClient).not.toHaveBeenCalled();
    expect(state.createClient).not.toHaveBeenCalled();
  });

  it('goes to a new quote for the client when asked to start with one', async () => {
    renderDialog();
    await type('Company name', 'Example Co');
    await userEvent.click(screen.getByRole('radio', { name: /A quote/ }));
    await submit();

    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith(
        '/worklenz/client-portal/quotes/create?clientId=client-7'
      )
    );
  });

  it('shows the sign-in link when the invitation email fails, and moves on once it is closed', async () => {
    state.addClient.mockResolvedValue(
      added({ requested: true, link: 'https://portal.example/invite' })
    );
    renderDialog();
    await type('Company name', 'Example Co');
    await type('Main contact', 'Pat');
    await type('Email', 'pat@example.com');
    await userEvent.click(screen.getByRole('checkbox'));
    await submit();

    const link = await screen.findByRole('button', { name: 'https://portal.example/invite' });
    expect(state.navigate).not.toHaveBeenCalled();
    await userEvent.click(link);
    expect(state.navigate).toHaveBeenCalledWith('/worklenz/client-portal/clients/client-9');
  });

  it('stays open and says why when the server refuses', async () => {
    state.createClient.mockResolvedValue({ done: false, message: 'Name already used' });
    renderDialog();
    await type('Company name', 'Example Co');
    await submit();

    await waitFor(() => expect(state.messageError).toHaveBeenCalledWith('Name already used'));
    expect(onClose).not.toHaveBeenCalled();
    expect(state.navigate).not.toHaveBeenCalled();
  });

  it('asks for an upgrade instead of saving without the plan feature', async () => {
    state.canUse = false;
    renderDialog();
    await type('Company name', 'Example Co');
    await submit();

    await waitFor(() => expect(state.dispatch).toHaveBeenCalledWith({ type: 'showUpgradePrompt' }));
    expect(state.createClient).not.toHaveBeenCalled();
  });

  it('hands over to the full wizard', async () => {
    renderDialog();
    await userEvent.click(
      screen.getByRole('button', { name: 'Assign projects or add a user to an existing client' })
    );
    expect(onClose).toHaveBeenCalled();
    expect(state.dispatch).toHaveBeenCalledWith({ type: 'toggleAddClientDrawer' });
  });
});
