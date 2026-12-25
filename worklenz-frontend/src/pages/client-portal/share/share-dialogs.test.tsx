import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? '').replace(/{{(\w+)}}/g, (_match, name: string) =>
        String(options?.[name] ?? '')
      ),
    i18n: { language: 'en' },
  }),
}));

const state = vi.hoisted(() => ({
  users: [] as unknown[],
  projects: [] as unknown[],
  recipients: [] as unknown[],
  templates: { invite: null, approval: null, general: null } as Record<string, string | null>,
  whatsappEvents: {
    approval_request: true,
    comment_or_reply: true,
    change_request_update: true,
    file_shared: true,
    milestone_change: true,
    project_update: true,
    access_changes: true,
  },
  updateUser: vi.fn(),
  removeUser: vi.fn(),
  addClient: vi.fn(),
  resendInvite: vi.fn(),
  createShareLink: vi.fn(),
  messageSuccess: vi.fn(),
  messageError: vi.fn(),
  messageWarning: vi.fn(),
  messageInfo: vi.fn(),
}));

const trigger =
  (fn: (...args: unknown[]) => unknown) =>
  (...args: unknown[]) => {
    const promise = Promise.resolve().then(() => fn(...args));
    return Object.assign(promise, { unwrap: () => promise });
  };

vi.mock('@/api/client-portal/portal-access-api', () => ({
  useGetPortalClientUsersQuery: () => ({
    currentData: { body: { items: state.users, total: state.users.length, page: 1, limit: 100 } },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useGetPortalSettingsQuery: () => ({
    data: {
      body: {
        settings: {
          message_templates: state.templates,
          client_whatsapp_events: state.whatsappEvents,
        },
      },
    },
    isLoading: false,
  }),
  useUpdatePortalClientUserMutation: () => [trigger(state.updateUser), { isLoading: false }],
  useRemovePortalUserMutation: () => [trigger(state.removeUser), { isLoading: false }],
  useAddPortalClientMutation: () => [trigger(state.addClient), { isLoading: false }],
  useResendPortalInvitationMutation: () => [trigger(state.resendInvite), { isLoading: false }],
}));

vi.mock('@/api/client-portal/portal-projects-api', () => ({
  useGetPortalProjectsQuery: () => ({
    data: { body: { items: state.projects } },
    isLoading: false,
  }),
}));

vi.mock('@/api/client-portal/portal-share-api', () => ({
  useGetShareLinkRecipientsQuery: () => ({
    currentData: {
      body: {
        recipients: state.recipients,
        client_name: 'Northwind',
        item_label: 'Homepage wireframe',
        workspace_name: 'Studio',
        sender_name: 'Sam',
      },
    },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useLazyGetShareLinkRecipientsQuery: () => [
    trigger(() =>
      Promise.resolve({
        body: {
          recipients: state.recipients,
          client_name: 'Northwind',
          item_label: 'Homepage wireframe',
          workspace_name: 'Studio',
          sender_name: 'Sam',
        },
      })
    ),
    { isFetching: false },
  ],
  useCreateShareLinkMutation: () => [trigger(state.createShareLink), { isLoading: false }],
}));

vi.mock('@/api/client-portal/portal-api-utils', () => ({
  getPortalErrorCode: (error: { code?: string }) => error?.code ?? null,
  getPortalErrorMessage: (error: { message?: string }, fallback: string) =>
    error?.message ?? fallback,
}));

vi.mock('@/shared/antd-imports', async importOriginal => {
  const actual = await importOriginal<typeof import('@/shared/antd-imports')>();
  return {
    ...actual,
    message: {
      success: state.messageSuccess,
      error: state.messageError,
      warning: state.messageWarning,
      info: state.messageInfo,
    },
  };
});

import type { ClientUser } from '@/types/client-portal/v2/access';
import { ClientAccessControl } from './ClientAccessControl';
import { ShareClientDialog } from './ShareClientDialog';
import { SendWhatsAppDialog } from './SendWhatsAppDialog';
import { NudgeBar } from './NudgeBar';
import { DEFAULT_NEW_PERSON_ACCESS } from './share-helpers';

const makeUser = (overrides: Partial<ClientUser> = {}): ClientUser => ({
  id: 'u-1',
  organization_id: 'org-1',
  organization_name: 'Northwind',
  name: 'Ada Lovelace',
  email: 'ada@northwind.example',
  phone: '+44 7700 900000',
  job_title: null,
  role: 'member',
  can_approve: false,
  sees_billing: false,
  status: 'active',
  account_deleted_at: null,
  restorable_until: null,
  invite_expired: false,
  invite_not_sent: false,
  new_link_requested: false,
  email_verified: true,
  invited_at: null,
  last_access_at: null,
  projects: [],
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  state.users = [makeUser()];
  state.projects = [{ id: 'p-1', name: 'Website' }];
  state.recipients = [
    {
      contact_id: 'u-1',
      name: 'Ada Lovelace',
      email: 'ada@northwind.example',
      phone: '+44 7700 900000',
      language: 'en',
      sign_in_required: false,
    },
  ];
  state.templates = { invite: null, approval: null, general: null };
  state.whatsappEvents = {
    approval_request: true,
    comment_or_reply: true,
    change_request_update: true,
    file_shared: true,
    milestone_change: true,
    project_update: true,
    access_changes: true,
  };
  state.updateUser.mockResolvedValue({ body: {} });
  state.addClient.mockResolvedValue({
    body: {
      user: { email: 'new@northwind.example' },
      invite: { requested: true, email_sent: true, link: null },
    },
  });
  state.createShareLink.mockResolvedValue({
    body: {
      url: 'https://portal.test/go#token123',
      expires_at: '2026-12-26T10:00:00Z',
      sign_in_required: false,
      contact_name: 'Ada Lovelace',
      contact_phone: '+44 7700 900000',
      contact_language: 'en',
    },
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});

describe('ClientAccessControl', () => {
  it('enforces admin and viewer locks', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ClientAccessControl value={DEFAULT_NEW_PERSON_ACCESS} onChange={onChange} />
    );

    const approve = screen.getByRole('checkbox', { name: 'Can approve' });
    const billing = screen.getByRole('checkbox', { name: 'Sees billing' });
    expect(approve).not.toBeChecked();
    expect(billing).not.toBeChecked();
    expect(approve).toBeEnabled();
    expect(billing).toBeEnabled();

    rerender(
      <ClientAccessControl
        value={{ role: 'admin', can_approve: false, sees_billing: false }}
        onChange={onChange}
      />
    );
    expect(approve).toBeChecked();
    expect(approve).toBeDisabled();
    expect(billing).toBeChecked();
    expect(billing).toBeDisabled();

    rerender(
      <ClientAccessControl
        value={{ role: 'viewer', can_approve: true, sees_billing: true }}
        onChange={onChange}
      />
    );
    expect(approve).not.toBeChecked();
    expect(approve).toBeDisabled();
    expect(billing).toBeChecked();
    expect(billing).toBeEnabled();
  });
});

describe('ShareClientDialog', () => {
  it('shows the sign-in-required explanation for users who have not signed in yet', () => {
    state.users = [makeUser({ email_verified: false, status: 'invited' })];
    render(
      <ShareClientDialog
        open
        onClose={vi.fn()}
        organizationId="org-1"
        organizationName="Northwind"
      />
    );
    expect(
      screen.getByText('Has not signed in yet. Their first sign-in needs an email code.')
    ).toBeInTheDocument();
  });

  it('adds a new person with both extra flags off by default', async () => {
    render(
      <ShareClientDialog
        open
        onClose={vi.fn()}
        organizationId="org-1"
        organizationName="Northwind"
      />
    );
    await userEvent.type(screen.getByLabelText('Full name'), 'Grace Hopper');
    await userEvent.type(screen.getByLabelText('Email'), 'grace@northwind.example');
    await userEvent.click(screen.getByRole('button', { name: /Add and send email invite/ }));

    await waitFor(() =>
      expect(state.addClient).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'existing_organization',
          organization_id: 'org-1',
          first_name: 'Grace',
          last_name: 'Hopper',
          email: 'grace@northwind.example',
          role: 'member',
          can_approve: false,
          sees_billing: false,
          send_invitation: true,
        })
      )
    );
  });

  it('reports partial failure by person name without losing successful updates', async () => {
    state.users = [
      makeUser({ id: 'u-1', name: 'Ada Lovelace' }),
      makeUser({ id: 'u-2', name: 'Alan Turing', email: 'alan@northwind.example' }),
    ];
    state.updateUser
      .mockResolvedValueOnce({ body: {} })
      .mockRejectedValueOnce({ message: 'Server busy' });

    render(
      <ShareClientDialog
        open
        onClose={vi.fn()}
        organizationId="org-1"
        organizationName="Northwind"
      />
    );

    const approveBoxes = screen.getAllByRole('checkbox', { name: 'Can approve' });
    await userEvent.click(approveBoxes[0]);
    await userEvent.click(approveBoxes[1]);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes (2)' }));

    expect(await screen.findByText('Some changes could not be saved')).toBeInTheDocument();
    expect(screen.getByText(/Alan Turing:/)).toBeInTheDocument();
    expect(state.updateUser).toHaveBeenCalledTimes(2);
  });
});

describe('SendWhatsAppDialog', () => {
  it('renders recipient language default, creates link only on click, and handles popup fallback', async () => {
    state.recipients = [
      {
        contact_id: 'u-1',
        name: 'Marie Curie',
        email: 'marie@northwind.example',
        phone: '+33 6 12 34 56 78',
        language: 'fr',
        sign_in_required: true,
      },
    ];
    const mockTab = { opener: {} as unknown, closed: false, location: { href: '' }, close: vi.fn() };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(mockTab as unknown as Window);

    render(
      <SendWhatsAppDialog
        open
        onClose={vi.fn()}
        clientId="org-1"
        targetType="approval"
        targetId="ap-1"
      />
    );

    // Link is NOT created on open.
    expect(state.createShareLink).not.toHaveBeenCalled();
    expect(await screen.findByText('First sign-in needs an email code')).toBeInTheDocument();
    expect(screen.getByText(/Whoever opens the link first is signed in as Marie/)).toBeInTheDocument();
    const textarea = screen.getByLabelText('Message') as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toContain('Bonjour Marie'));
    expect(textarea.value).toContain('[sign-in link]');

    await userEvent.click(screen.getByRole('button', { name: /Open WhatsApp/ }));

    await waitFor(() =>
      expect(state.createShareLink).toHaveBeenCalledWith({
        contact_id: 'u-1',
        target_type: 'approval',
        target_id: 'ap-1',
        channel: 'whatsapp',
        include_link: true,
      })
    );
    expect(openSpy).toHaveBeenCalledWith('about:blank', '_blank');
    expect(mockTab.opener).toBeNull();
    await waitFor(() =>
      expect(mockTab.location.href).toContain('https://wa.me/33612345678?text=')
    );
    expect(decodeURIComponent(mockTab.location.href)).toContain('https://portal.test/go#token123');
    expect(await screen.findByText('WhatsApp link ready')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy message/ })).toBeInTheDocument();
    openSpy.mockRestore();
  });

  it('closes the blank tab, keeps draft text, and shows error on API failure', async () => {
    const mockTab = { opener: {} as unknown, closed: false, location: { href: '' }, close: vi.fn() };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(mockTab as unknown as Window);
    state.createShareLink.mockRejectedValueOnce({ message: 'Contact unavailable' });

    render(
      <SendWhatsAppDialog
        open
        onClose={vi.fn()}
        clientId="org-1"
        targetType="approval"
        targetId="ap-1"
      />
    );

    const textarea = screen.getByLabelText('Message') as HTMLTextAreaElement;
    await userEvent.clear(textarea);
    await userEvent.type(textarea, 'My custom message');
    await userEvent.click(screen.getByRole('button', { name: /Open WhatsApp/ }));

    expect(await screen.findByText('Contact unavailable')).toBeInTheDocument();
    expect(mockTab.close).toHaveBeenCalled();
    expect(textarea.value).toBe('My custom message');
    openSpy.mockRestore();
  });
});

describe('NudgeBar', () => {
  it('shows nudged today and hides WhatsApp when the matching event is off', () => {
    state.whatsappEvents.approval_request = false;
    render(
      <NudgeBar
        clientId="org-1"
        targetType="approval"
        targetId="ap-1"
        lastNudge={{
          at: new Date().toISOString(),
          by_name: 'Sam',
          channel: 'copy',
          contact_name: 'Ada',
        }}
      />
    );

    expect(screen.getByText('Nudged today by Sam')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Send on WhatsApp/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy link/ })).toBeInTheDocument();
  });
});
