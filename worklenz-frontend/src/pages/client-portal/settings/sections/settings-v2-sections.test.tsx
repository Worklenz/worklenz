import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Labels come from i18n; the tests assert the default text each row falls back to.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? '').replace(/{{(\w+)}}/g, (_match, name: string) =>
        String(options?.[name] ?? '')
      ),
  }),
}));

const rolesState = vi.hoisted(() => ({
  value: {
    data: undefined as unknown,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  },
}));

vi.mock('@/api/client-portal/portal-counts-api', () => ({
  useGetClientRolesQuery: () => rolesState.value,
}));

import type { PortalSettingsV2 } from '@/types/client-portal/v2';
import { SharingVisibilitySection } from './SharingVisibilitySection';
import { ClientRolesSection } from './ClientRolesSection';
import { SignInSection } from './SignInSection';
import { NotificationsSection } from './NotificationsSection';
import {
  DEFAULT_MESSAGE_TEMPLATES,
  MAX_TEMPLATE_LENGTH,
  MessageTemplatesSection,
} from './MessageTemplatesSection';

const makeSettings = (overrides: Partial<PortalSettingsV2> = {}): PortalSettingsV2 => ({
  show_progress: true,
  show_tasks: true,
  show_files: true,
  show_invoices: false,
  allow_client_uploads_default: true,
  admins_can_invite_users: false,
  admins_can_remove_users: false,
  client_email_events: {
    approval_request: true,
    comment_or_reply: true,
    file_shared: false,
    milestone_change: false,
    project_update: false,
    change_request_update: true,
    access_changes: true,
  },
  client_whatsapp_events: {
    approval_request: true,
    comment_or_reply: false,
    file_shared: false,
    milestone_change: false,
    project_update: false,
    change_request_update: false,
    access_changes: true,
  },
  team_email_events: {
    client_comment: true,
    approval_decision: true,
    change_request: true,
    client_file_upload: false,
    payment_submitted: false,
  },
  message_templates: {
    invite: null,
    approval: null,
    general: null,
  },
  ...overrides,
});

beforeEach(() => {
  rolesState.value = {
    data: undefined,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  };
});

describe('SharingVisibilitySection', () => {
  it('shows how much is shared and writes each switch', async () => {
    const onChange = vi.fn();
    render(
      <SharingVisibilitySection
        settings={makeSettings()}
        shared={{
          tasks: { shared: 3, total: 12 },
          files: { shared: 0, total: 0 },
          milestones: { shared: 2, total: 2 },
        }}
        onChange={onChange}
      />
    );

    expect(screen.getByText('3 of 12 client visible')).toBeInTheDocument();
    expect(screen.getByText('0 of 0 client visible')).toBeInTheDocument();
    expect(screen.getByText('2 of 2 client visible')).toBeInTheDocument();
    expect(screen.getByText('Fixed rules')).toBeInTheDocument();

    for (const [name, key] of [
      ['Show progress and milestones', 'show_progress'],
      ['Show tasks', 'show_tasks'],
      ['Show files', 'show_files'],
    ]) {
      await userEvent.click(screen.getByRole('switch', { name }));
      expect(onChange).toHaveBeenLastCalledWith({ [key]: false });
    }

    await userEvent.click(screen.getByRole('switch', { name: 'Show Invoices in the client portal' }));
    expect(onChange).toHaveBeenCalledWith({ show_invoices: true });

    await userEvent.click(
      screen.getByRole('switch', { name: 'Allow client uploads on new portal projects' })
    );
    expect(onChange).toHaveBeenCalledWith({ allow_client_uploads_default: false });
  });

  it('does not render counts while they are still loading', () => {
    render(<SharingVisibilitySection settings={makeSettings()} shared={undefined} onChange={vi.fn()} />);
    expect(screen.queryByText(/client visible$/)).not.toBeInTheDocument();
  });
});

describe('ClientRolesSection', () => {
  const roles = [
    {
      role: 'admin',
      label: 'Client Admin',
      description: 'Admin',
      can: { view: true, comment: true, upload: true, submit_change_request: true, approve: true, manage_users: true },
    },
    {
      role: 'viewer',
      label: 'Client Viewer',
      description: 'Viewer',
      can: { view: true, comment: false, upload: false, submit_change_request: false, approve: false, manage_users: false },
    },
  ];

  it('renders the matrix the server returns, one column per role', () => {
    rolesState.value = { ...rolesState.value, data: { body: roles } };
    render(<ClientRolesSection settings={makeSettings()} onChange={vi.fn()} />);

    expect(screen.getByRole('columnheader', { name: 'Client Admin' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Client Viewer' })).toBeInTheDocument();

    const approveRow = screen.getByText('Approve items or request changes (with Can approve)').closest('tr') as HTMLElement;
    expect(within(approveRow).getAllByLabelText('Allowed')).toHaveLength(1);
    expect(within(approveRow).getAllByLabelText('Not allowed')).toHaveLength(1);
    expect(screen.getByText('Can approve')).toBeInTheDocument();
    expect(screen.getByText('Sees billing')).toBeInTheDocument();
    expect(screen.getByText(/New people start without either extra/)).toBeInTheDocument();
  });

  it('offers a retry when the roles cannot be loaded', async () => {
    const refetch = vi.fn();
    rolesState.value = { ...rolesState.value, isError: true, refetch };
    render(<ClientRolesSection settings={makeSettings()} onChange={vi.fn()} />);

    expect(screen.getByText('The role permissions could not be loaded.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('writes the two Client Admin switches', async () => {
    rolesState.value = { ...rolesState.value, data: { body: roles } };
    const onChange = vi.fn();
    render(<ClientRolesSection settings={makeSettings()} onChange={onChange} />);

    await userEvent.click(screen.getByRole('switch', { name: 'Let Client Admins invite users' }));
    expect(onChange).toHaveBeenCalledWith({ admins_can_invite_users: true });
    await userEvent.click(screen.getByRole('switch', { name: 'Let Client Admins remove users' }));
    expect(onChange).toHaveBeenCalledWith({ admins_can_remove_users: true });
  });
});

describe('NotificationsSection', () => {
  it('keeps in-app alerts locked on and merges an email toggle into the existing events', async () => {
    const onChange = vi.fn();
    const settings = makeSettings();
    render(<NotificationsSection settings={settings} onChange={onChange} />);

    for (const name of ['In-app: New approval request (always on)', 'In-app: Client file upload (always on)']) {
      const lockedSwitch = screen.getByRole('switch', { name });
      expect(lockedSwitch).toBeDisabled();
      expect(lockedSwitch).toBeChecked();
    }

    await userEvent.click(screen.getByRole('switch', { name: 'Email: File shared' }));
    expect(onChange).toHaveBeenCalledWith({
      client_email_events: { ...settings.client_email_events, file_shared: true },
    });

    await userEvent.click(screen.getByRole('switch', { name: 'Email: Client file upload' }));
    expect(onChange).toHaveBeenCalledWith({
      team_email_events: { ...settings.team_email_events, client_file_upload: true },
    });

    await userEvent.click(screen.getByRole('switch', { name: 'WhatsApp: File shared' }));
    expect(onChange).toHaveBeenCalledWith({
      client_whatsapp_events: { ...settings.client_whatsapp_events, file_shared: true },
    });

    await userEvent.click(screen.getByRole('switch', { name: 'Email: A client sends payment details' }));
    expect(onChange).toHaveBeenCalledWith({
      team_email_events: { ...settings.team_email_events, payment_submitted: true },
    });
  });

  it('lists all seven client events (Email and WhatsApp) and five team events', () => {
    render(<NotificationsSection settings={makeSettings()} onChange={vi.fn()} />);
    expect(screen.getAllByRole('switch', { name: /^Email: / })).toHaveLength(12);
    expect(screen.getAllByRole('switch', { name: /^WhatsApp: / })).toHaveLength(7);
    expect(screen.getByText(/WhatsApp messages are never sent on their own/)).toBeInTheDocument();
  });
});

describe('SignInSection', () => {
  it('displays read-only sign-in facts with no controls', () => {
    render(<SignInSection />);
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByText('No passwords')).toBeInTheDocument();
    expect(screen.getByText('Email code sign-in')).toBeInTheDocument();
    expect(screen.getByText(/24 hours/)).toBeInTheDocument();
    expect(screen.getByText(/30 days from last use/)).toBeInTheDocument();
    expect(screen.getByText(/Payments and account changes from a shared link need an email code/)).toBeInTheDocument();
  });
});

describe('MessageTemplatesSection', () => {
  it('renders defaults and hides Use default until customized', () => {
    render(<MessageTemplatesSection settings={makeSettings()} onChange={vi.fn()} />);

    expect(screen.getByText(DEFAULT_MESSAGE_TEMPLATES.invite)).toBeInTheDocument();
    expect(screen.getByText(DEFAULT_MESSAGE_TEMPLATES.approval)).toBeInTheDocument();
    expect(screen.getByText(DEFAULT_MESSAGE_TEMPLATES.general)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Use default/ })).not.toBeInTheDocument();
  });

  it('shows Use default for a customized template and resets it to null', async () => {
    const onChange = vi.fn();
    render(
      <MessageTemplatesSection
        settings={makeSettings({
          message_templates: {
            invite: 'Custom invite text {link}',
            approval: null,
            general: null,
          },
        })}
        onChange={onChange}
      />
    );

    expect(screen.getByText('Custom invite text {link}')).toBeInTheDocument();
    const resetButtons = screen.getAllByRole('button', { name: /Use default/ });
    expect(resetButtons).toHaveLength(1);

    await userEvent.click(resetButtons[0]);
    expect(onChange).toHaveBeenCalledWith({
      message_templates: { invite: null, approval: null, general: null },
    });
  });

  it('validates the 1000 character limit and disables saving when exceeded', async () => {
    const onChange = vi.fn();
    render(<MessageTemplatesSection settings={makeSettings()} onChange={onChange} />);

    await userEvent.click(screen.getByRole('button', { name: 'Edit Portal invite' }));
    const editor = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(editor, { target: { value: 'a'.repeat(MAX_TEMPLATE_LENGTH + 1) } });

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(`Message must be ${MAX_TEMPLATE_LENGTH} characters or fewer.`);
    expect(within(dialog).getByText(`${MAX_TEMPLATE_LENGTH + 1} / ${MAX_TEMPLATE_LENGTH}`)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save template' })).toBeDisabled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('inserts placeholders at cursor and previews missing link appended at the end', async () => {
    const onChange = vi.fn();
    render(<MessageTemplatesSection settings={makeSettings()} onChange={onChange} />);

    await userEvent.click(screen.getByRole('button', { name: 'Edit Approval reminder' }));
    const editor = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'Hello  please check' } });
    editor.setSelectionRange(6, 6);

    await userEvent.click(screen.getByRole('button', { name: '{first_name}' }));
    expect(editor.value).toBe('Hello {first_name} please check');

    const preview = screen.getByTestId('template-live-preview');
    expect(preview).toHaveTextContent('Hello Sam please check https://portal.worklenz.com/go#abc123');
    expect(screen.getAllByText('The link is added at the end if {link} is missing.').length).toBeGreaterThan(0);

    await userEvent.click(screen.getByRole('button', { name: 'Save template' }));
    expect(onChange).toHaveBeenCalledWith({
      message_templates: {
        invite: null,
        approval: 'Hello {first_name} please check',
        general: null,
      },
    });
  });

  it('stores null when saving an empty message template', async () => {
    const onChange = vi.fn();
    render(
      <MessageTemplatesSection
        settings={makeSettings({
          message_templates: { invite: null, approval: 'Custom', general: null },
        })}
        onChange={onChange}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: 'Edit Approval reminder' }));
    const editor = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(editor, { target: { value: '   ' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save template' }));

    expect(onChange).toHaveBeenCalledWith({
      message_templates: { invite: null, approval: null, general: null },
    });
  });
});
