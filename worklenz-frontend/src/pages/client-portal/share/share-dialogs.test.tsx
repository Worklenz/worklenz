import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      String(state.translations[key] ?? options?.defaultValue ?? '').replace(/{{(\w+)}}/g, (_match, name: string) =>
        String(options?.[name] ?? '')
      ),
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ isAdmin: state.isAdmin }) }));

const state = vi.hoisted(() => ({
  isAdmin: true,
  translations: {} as Record<string, string>,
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
  fetchRecipients: vi.fn(),
  isSavingPhone: false,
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
  useUpdatePortalClientUserMutation: () => [trigger(state.updateUser), { isLoading: state.isSavingPhone }],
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
    trigger((...args: unknown[]) => state.fetchRecipients(...args)),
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
  state.isAdmin = true;
  state.isSavingPhone = false;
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
  state.fetchRecipients.mockImplementation(() =>
    Promise.resolve({
      body: {
        recipients: state.recipients,
        client_name: 'Northwind',
        item_label: 'Homepage wireframe',
        workspace_name: 'Studio',
        sender_name: 'Sam',
      },
    })
  );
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

  it('drops the save error of a person who is then removed', async () => {
    state.users = [makeUser({ id: 'u-1', name: 'Ada Lovelace' })];
    state.updateUser.mockRejectedValueOnce({ message: 'Server busy' });
    state.removeUser.mockResolvedValueOnce({ body: {} });
    render(<ShareClientDialog open onClose={vi.fn()} organizationId="org-1" organizationName="Northwind" />);

    await userEvent.click(screen.getAllByRole('checkbox', { name: 'Can approve' })[0]);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes (1)' }));
    expect(await screen.findByText('Some changes could not be saved')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Remove Ada Lovelace/ }));
    const confirm = (await screen.findAllByRole('button', { name: /^Remove/ })).find(
      button => !/Ada Lovelace/.test(button.getAttribute('aria-label') ?? '')
    );
    await userEvent.click(confirm!);
    await waitFor(() => expect(state.messageSuccess).toHaveBeenCalled());
    expect(screen.queryByText('Some changes could not be saved')).not.toBeInTheDocument();
  });

  it('hides the WhatsApp button when access_changes is off while keeping Copy link', () => {
    state.whatsappEvents.access_changes = false;
    render(
      <ShareClientDialog
        open
        onClose={vi.fn()}
        organizationId="org-1"
        organizationName="Northwind"
      />
    );

    expect(screen.queryByRole('button', { name: /Send on WhatsApp/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy link/ })).toBeInTheDocument();
  });

  it('preserves earlier failure and later unsaved drafts across confirmation', async () => {
    state.users = [
      makeUser({ id: 'u-1', name: 'Ada Lovelace', email: 'ada@northwind.example' }),
      makeUser({ id: 'u-2', name: 'Ben Carter', email: 'ben@northwind.example', role: 'member', can_approve: true }),
      makeUser({ id: 'u-3', name: 'Carol Diaz', email: 'carol@northwind.example' }),
    ];
    state.updateUser
      .mockRejectedValueOnce({ message: 'Ada save failed' })
      .mockRejectedValueOnce({ code: 'PENDING_APPROVALS', message: 'Pending approval warning' })
      .mockResolvedValueOnce({ body: {} });

    render(
      <ShareClientDialog
        open
        onClose={vi.fn()}
        organizationId="org-1"
        organizationName="Northwind"
      />
    );

    const approveBoxes = screen.getAllByRole('checkbox', { name: 'Can approve' });
    await userEvent.click(approveBoxes[0]); // Ada (fails)
    await userEvent.click(approveBoxes[1]); // Ben (needs confirmation)
    await userEvent.click(approveBoxes[2]); // Carol (not attempted yet)
    await userEvent.click(screen.getByRole('button', { name: 'Save changes (3)' }));

    // Warning opens for Ben and Ada's failure remains visible.
    expect(await screen.findByText('This leaves an approval without an approver')).toBeInTheDocument();
    expect(screen.getByText(/Ada Lovelace:/)).toBeInTheDocument();
    expect(screen.getByText(/Ada save failed/)).toBeInTheDocument();

    // Confirming Ben succeeds for Ben only: Ada's error stays visible, Carol stays dirty, no "saved" toast.
    await userEvent.click(screen.getByRole('button', { name: 'Continue anyway' }));

    await waitFor(() => expect(state.updateUser).toHaveBeenCalledTimes(3));
    expect(screen.getByText(/Ada Lovelace:/)).toBeInTheDocument();
    expect(screen.getByText(/Ada save failed/)).toBeInTheDocument();
    expect(state.messageSuccess).not.toHaveBeenCalledWith('Access changes saved.');
    expect(screen.getByRole('button', { name: 'Save changes (2)' })).toBeInTheDocument();
  });

  it('keeps only the latest copy-link result when two people resolve out of order', async () => {
    state.users = [
      makeUser({ id: 'u-a', name: 'Ada Lovelace', email: 'ada@northwind.example' }),
      makeUser({ id: 'u-b', name: 'Ben Carter', email: 'ben@northwind.example' }),
    ];
    let resolveA!: (value: unknown) => void;
    let resolveB!: (value: unknown) => void;
    state.createShareLink
      .mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveB = resolve; }));

    render(
      <ShareClientDialog
        open
        onClose={vi.fn()}
        organizationId="org-1"
        organizationName="Northwind"
      />
    );

    const copyButtons = screen.getAllByRole('button', { name: /Copy link for/ });
    await userEvent.click(copyButtons[0]); // A starts
    await userEvent.click(copyButtons[1]); // B starts

    await waitFor(() => expect(state.createShareLink).toHaveBeenCalledTimes(2));

    // B finishes first.
    resolveB({
      body: { url: 'https://portal.test/go#ben-link', sign_in_required: false },
    });
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://portal.test/go#ben-link')
    );

    // A finishes later — must NOT overwrite clipboard or show another toast.
    resolveA({
      body: { url: 'https://portal.test/go#ada-link', sign_in_required: false },
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith('https://portal.test/go#ben-link');
    expect(state.messageSuccess).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['signs them in', false, /works once, within 24 hours, and signs them in/],
    ['needs an email code first', true, /within 24 hours\. .*first sign-in needs an email code/],
  ])('shows a link that could not be copied and says it %s', async (_name, signInRequired, text) => {
    state.users = [makeUser({ name: 'Ada Lovelace', email: 'ada@northwind.example' })];
    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('Denied'));
    state.createShareLink.mockResolvedValueOnce({
      body: { url: 'https://portal.test/go#ada-link', sign_in_required: signInRequired },
    });
    render(
      <ShareClientDialog
        open
        onClose={vi.fn()}
        organizationId="org-1"
        organizationName="Northwind"
      />
    );

    await userEvent.click(screen.getByRole('button', { name: /Copy link for/ }));
    expect(await screen.findByText('https://portal.test/go#ada-link')).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/could not be sent/)).not.toBeInTheDocument();
  });

  it('says so when an invitation could not be resent and there is no link to share', async () => {
    state.users = [makeUser({ status: 'invited' })];
    state.resendInvite.mockResolvedValueOnce({ body: { emailSent: false, link: null } });
    render(<ShareClientDialog open onClose={vi.fn()} organizationId="org-1" organizationName="Northwind" />);

    await userEvent.click(screen.getByRole('button', { name: /Resend email invite to/ }));
    await waitFor(() => expect(state.messageError).toHaveBeenCalledWith('Could not resend the invitation.'));
    expect(state.messageSuccess).not.toHaveBeenCalled();
  });

  it('still reports a resend after a link was copied for someone else meanwhile', async () => {
    state.users = [
      makeUser({ status: 'invited' }),
      makeUser({ id: 'u-2', name: 'Ben Carter', email: 'ben@northwind.example' }),
    ];
    let finishResend!: (value: unknown) => void;
    state.resendInvite.mockImplementationOnce(() => new Promise(resolve => { finishResend = resolve; }));
    render(<ShareClientDialog open onClose={vi.fn()} organizationId="org-1" organizationName="Northwind" />);

    await userEvent.click(screen.getByRole('button', { name: /Resend email invite to/ }));
    await userEvent.click(screen.getByRole('button', { name: /Copy link for Ben Carter/ }));
    finishResend({ body: { emailSent: true, link: null } });
    await waitFor(() =>
      expect(state.messageSuccess).toHaveBeenCalledWith('Invitation resent to ada@northwind.example.')
    );
  });

  it('writes nothing when the dialog closes before a copy-link result arrives', async () => {
    let resolveLink!: (value: unknown) => void;
    state.createShareLink.mockImplementationOnce(
      () => new Promise(resolve => { resolveLink = resolve; })
    );

    const { rerender } = render(
      <ShareClientDialog
        open
        onClose={vi.fn()}
        organizationId="org-1"
        organizationName="Northwind"
      />
    );

    await userEvent.click(screen.getByRole('button', { name: /Copy link for/ }));
    await waitFor(() => expect(state.createShareLink).toHaveBeenCalledTimes(1));

    rerender(
      <ShareClientDialog
        open={false}
        onClose={vi.fn()}
        organizationId="org-1"
        organizationName="Northwind"
      />
    );

    resolveLink({
      body: { url: 'https://portal.test/go#late-link', sign_in_required: false },
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(state.messageSuccess).not.toHaveBeenCalled();
    expect(state.messageError).not.toHaveBeenCalled();
  });

  it('ignores a late add-person fallback link after closing the dialog', async () => {
    let resolveAdd!: (value: unknown) => void;
    state.addClient.mockImplementationOnce(
      () => new Promise(resolve => { resolveAdd = resolve; })
    );

    const { rerender } = render(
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
    await waitFor(() => expect(state.addClient).toHaveBeenCalledTimes(1));

    rerender(
      <ShareClientDialog
        open={false}
        onClose={vi.fn()}
        organizationId="org-1"
        organizationName="Northwind"
      />
    );

    resolveAdd({
      body: {
        user: { email: 'grace@northwind.example' },
        invite: { requested: true, email_sent: false, link: 'https://portal.test/invite-late' },
      },
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(state.messageWarning).not.toHaveBeenCalled();
    expect(screen.queryByText('https://portal.test/invite-late')).not.toBeInTheDocument();
  });

  it('warns when an invite was requested but not sent and no link was returned', async () => {
    state.addClient.mockResolvedValueOnce({
      body: {
        user: { email: 'grace@northwind.example' },
        invite: { requested: true, email_sent: false, link: null },
      },
    });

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
      expect(state.messageWarning).toHaveBeenCalledWith(
        'Added grace@northwind.example, but the invitation could not be sent. You can resend it from the list above.'
      )
    );
    expect(state.messageSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText('Share invitation link')).not.toBeInTheDocument();
  });

  it('warns and shows the fallback link when an invite email fails with a link', async () => {
    state.addClient.mockResolvedValueOnce({
      body: {
        user: { email: 'grace@northwind.example' },
        invite: { requested: true, email_sent: false, link: 'https://portal.test/fallback-invite' },
      },
    });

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
      expect(state.messageWarning).toHaveBeenCalledWith(
        'Added grace@northwind.example, but the email could not be sent. Share this link instead.'
      )
    );
    expect(state.messageSuccess).not.toHaveBeenCalled();
    expect(await screen.findByText('https://portal.test/fallback-invite')).toBeInTheDocument();
    expect(screen.getByText(/could not be sent\. Share this link with them instead/)).toBeInTheDocument();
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

  it('disables controls while creating a link and ignores stale results on item change', async () => {
    state.recipients = [
      {
        contact_id: 'u-1',
        name: 'Ada Lovelace',
        email: 'ada@northwind.example',
        phone: '+44 7700 900000',
        language: 'en',
        sign_in_required: false,
      },
      {
        contact_id: 'u-2',
        name: 'Ben Carter',
        email: 'ben@northwind.example',
        phone: '+44 7700 900001',
        language: 'en',
        sign_in_required: false,
      },
    ];
    let resolveLink!: (value: unknown) => void;
    state.createShareLink.mockImplementationOnce(
      () => new Promise(resolve => { resolveLink = resolve; })
    );
    const mockTab = { opener: {} as unknown, closed: false, location: { href: '' }, close: vi.fn() };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(mockTab as unknown as Window);

    const { rerender } = render(
      <SendWhatsAppDialog
        open
        onClose={vi.fn()}
        clientId="org-1"
        targetType="approval"
        targetId="ap-1"
      />
    );

    await userEvent.click(screen.getByRole('button', { name: /Open WhatsApp/ }));

    await waitFor(() => expect(screen.getByLabelText('Message')).toBeDisabled());
    expect(screen.getByRole('combobox', { name: 'To' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Template' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Include a sign-in link' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit number' })).toBeDisabled();

    // Switch item before the link creation finishes.
    rerender(
      <SendWhatsAppDialog
        open
        onClose={vi.fn()}
        clientId="org-1"
        targetType="approval"
        targetId="ap-2"
      />
    );

    resolveLink({
      body: {
        url: 'https://portal.test/go#stale-ada',
        expires_at: '2026-12-26T10:00:00Z',
        sign_in_required: false,
      },
    });

    await waitFor(() => expect(mockTab.close).toHaveBeenCalled());
    expect(mockTab.location.href).toBe('');
    expect(screen.queryByText('WhatsApp link ready')).not.toBeInTheDocument();
    openSpy.mockRestore();
  });

  it('clears lastResult when editing the message, saving a phone number, or clicking Copy link', async () => {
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

    const generateReady = async () => {
      await userEvent.click(screen.getByRole('button', { name: /Open WhatsApp/ }));
      expect(await screen.findByText('WhatsApp link ready')).toBeInTheDocument();
    };

    // Edit message clears lastResult.
    await generateReady();
    await userEvent.type(screen.getByLabelText('Message'), ' extra');
    expect(screen.queryByText('WhatsApp link ready')).not.toBeInTheDocument();

    // Save phone clears lastResult.
    await generateReady();
    await userEvent.click(screen.getByRole('button', { name: 'Edit number' }));
    const phoneInput = screen.getByLabelText('Phone number');
    await userEvent.clear(phoneInput);
    await userEvent.type(phoneInput, '+1 555 0199');
    await userEvent.click(screen.getByRole('button', { name: 'Save number' }));
    await waitFor(() => expect(screen.queryByText('WhatsApp link ready')).not.toBeInTheDocument());

    // Copy link clears lastResult.
    await generateReady();
    await userEvent.click(screen.getByRole('button', { name: /Copy link/ }));
    await waitFor(() => expect(screen.queryByText('WhatsApp link ready')).not.toBeInTheDocument());
    openSpy.mockRestore();
  });

  it('disables Open WhatsApp and Copy link while saving a phone number', async () => {
    state.isSavingPhone = true;

    render(
      <SendWhatsAppDialog
        open
        onClose={vi.fn()}
        clientId="org-1"
        targetType="approval"
        targetId="ap-1"
      />
    );

    expect(screen.getByRole('button', { name: /Open WhatsApp/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Copy link/ })).toBeDisabled();
    expect(state.createShareLink).not.toHaveBeenCalled();
  });
});

describe('for an account owner', () => {
  beforeEach(() => {
    state.isAdmin = false;
  });

  it('manages people without sign-in links, roles or permissions', async () => {
    render(
      <ShareClientDialog open onClose={vi.fn()} organizationId="org-1" organizationName="Northwind" />
    );

    expect(screen.queryByRole('button', { name: /Copy link/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Only a workspace owner or admin can change roles/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Access level for Ada Lovelace' })).toBeDisabled();
    screen
      .getAllByRole('checkbox', { name: 'Sees billing' })
      .forEach(box => expect(box).toBeDisabled());
    screen
      .getAllByRole('checkbox', { name: 'Can approve' })
      .forEach(box => expect(box).toBeDisabled());

    await userEvent.click(screen.getByRole('combobox', { name: 'Access level' }));
    expect((await screen.findAllByText('Read only')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Client admin')).not.toBeInTheDocument();
  });

  it('sends a WhatsApp message without a sign-in link', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    state.createShareLink.mockResolvedValue({ body: { url: null, sign_in_required: false } });
    render(
      <SendWhatsAppDialog open onClose={vi.fn()} clientId="org-1" targetType="approval" targetId="ap-1" />
    );

    expect(screen.queryByRole('button', { name: /Copy link/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByText(/Whoever opens the link first/)).not.toBeInTheDocument();
    const draft = screen
      .getAllByRole('textbox')
      .find(box => box.tagName === 'TEXTAREA') as HTMLTextAreaElement;
    await waitFor(() => expect(draft.value).not.toBe(''));
    expect(draft.value).not.toContain('[sign-in link]');

    await userEvent.click(screen.getByRole('button', { name: /Open WhatsApp/ }));
    await waitFor(() =>
      expect(state.createShareLink).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'whatsapp', include_link: false })
      )
    );
  });

  it('nudges on WhatsApp only', () => {
    render(<NudgeBar clientId="org-1" targetType="approval" targetId="ap-1" />);
    expect(screen.getByRole('button', { name: /Send on WhatsApp/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Copy link/ })).not.toBeInTheDocument();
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

  it('uses the translated link marker when the translations load after the message was drafted', async () => {
    state.recipients = [
      { contact_id: 'u-1', name: 'Marie Curie', email: 'm@x.example', phone: '+33612345678', language: 'en', sign_in_required: false },
    ];
    const dialog = () => (
      <SendWhatsAppDialog open onClose={vi.fn()} clientId="org-1" targetType="approval" targetId="ap-1" />
    );
    const { rerender } = render(dialog());
    const draft = () => (screen.getAllByRole('textbox').find(box => box.tagName === 'TEXTAREA') as HTMLTextAreaElement).value;
    await waitFor(() => expect(draft()).toContain('[sign-in link]'));
    try {
      state.translations = { 'whatsapp.linkMarker': '[lien]' };
      rerender(dialog());
      await waitFor(() => expect(draft()).toContain('[lien]'));
      expect(draft()).not.toContain('[sign-in link]');
    } finally {
      state.translations = {};
    }
  });

  it('ignores a stale recipient lookup after the target item changes', async () => {
    let resolveFirst!: (value: unknown) => void;
    state.fetchRecipients.mockImplementationOnce(
      () => new Promise(resolve => { resolveFirst = resolve; })
    );

    const { rerender } = render(
      <NudgeBar clientId="org-1" targetType="approval" targetId="ap-1" />
    );

    await userEvent.click(screen.getByRole('button', { name: /Copy link/ }));
    rerender(<NudgeBar clientId="org-1" targetType="approval" targetId="ap-2" />);

    resolveFirst({
      body: {
        recipients: [
          {
            contact_id: 'u-old-1',
            name: 'Old Ada',
            email: 'old-ada@northwind.example',
            phone: null,
            language: 'en',
            sign_in_required: false,
          },
          {
            contact_id: 'u-old-2',
            name: 'Old Ben',
            email: 'old-ben@northwind.example',
            phone: null,
            language: 'en',
            sign_in_required: false,
          },
        ],
      },
    });

    await waitFor(() => expect(state.fetchRecipients).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Copy link for')).not.toBeInTheDocument();
    expect(state.createShareLink).not.toHaveBeenCalled();
  });
});
