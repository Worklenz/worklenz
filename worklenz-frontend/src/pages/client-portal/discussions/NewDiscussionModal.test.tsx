import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DiscussionTargetClient } from '@/types/client-portal/v2';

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
  startThread: vi.fn(),
  audience: 'loaded' as 'loaded' | 'loading' | 'failed',
  refetchAudience: vi.fn(),
  targetsQuery: vi.fn(),
  clientOptionsQuery: vi.fn(),
  projectOptionsQuery: vi.fn(),
  targets: [] as DiscussionTargetClient[],
  projectOptions: {
    context: {
      tasks: [] as Array<{ id: string; label: string }>,
      files: [] as Array<{ id: string; label: string }>,
      approvals: [] as Array<{ id: string; label: string }>,
    },
    mentions: [
      { id: 'u-1', name: 'Alex Rivera' },
      { id: 'u-2', name: 'Jamie Wu' },
    ],
    members: [],
  },
  clientOptions: {
    mentions: [
      { id: 'u-1', name: 'Alex Rivera' },
      { id: 'u-2', name: 'Jamie Wu' },
    ],
    members: [{ id: 'm-1', name: 'Sam Patel' }],
  },
  messageSuccess: vi.fn(),
  messageError: vi.fn(),
  presign: vi.fn(),
  confirm: vi.fn(),
  upload: vi.fn(),
}));

// `data` keeps the previous target's people while the next one loads, as RTK Query does.
const audienceResult = (body: unknown) => ({
  data: body,
  currentData: state.audience === 'loaded' ? body : undefined,
  isLoading: false,
  isFetching: state.audience === 'loading',
  isError: state.audience === 'failed',
  refetch: state.refetchAudience,
});

const trigger =
  (fn: (...args: unknown[]) => unknown) =>
  (...args: unknown[]) => {
    const promise = Promise.resolve().then(() => fn(...args));
    return Object.assign(promise, { unwrap: () => promise });
  };

vi.mock('@/api/client-portal/portal-projects-api', () => ({
  usePresignPortalFileMutation: () => [trigger(state.presign)],
  useConfirmPortalFileMutation: () => [trigger(state.confirm)],
}));

vi.mock('@/api/projects/project-files.api.service', () => ({ default: { uploadDirect: state.upload } }));

vi.mock('@/api/client-portal/portal-workflow-api', () => ({
  useGetDiscussionTargetsQuery: (params: { search?: string; client_id?: string }, options?: { skip?: boolean }) => {
    state.targetsQuery(params, options);
    return {
      data: options?.skip ? undefined : { body: { clients: state.targets } },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };
  },
  useGetThreadOptionsQuery: (projectId: string, options?: { skip?: boolean }) => {
    state.projectOptionsQuery(projectId, options);
    return {
      ...audienceResult(options?.skip ? undefined : { body: state.projectOptions }),
      projectId,
    };
  },
  useGetClientThreadOptionsQuery: (clientId: string, options?: { skip?: boolean }) => {
    state.clientOptionsQuery(clientId, options);
    return {
      ...audienceResult(options?.skip ? undefined : { body: state.clientOptions }),
      clientId,
    };
  },
  useStartThreadMutation: () => [trigger(state.startThread), { isLoading: false }],
}));

vi.mock('@/shared/antd-imports', async importOriginal => {
  const actual = await importOriginal<typeof import('@/shared/antd-imports')>();
  return {
    ...actual,
    message: { success: state.messageSuccess, error: state.messageError, warning: vi.fn(), info: vi.fn() },
  };
});

// ProseMirror needs a real layout engine; a textarea plays the editor here.
vi.mock('./RichMessageEditor', async () => {
  const { RichMessageEditorStub } = await import('./richMessageEditorStub');
  return { RichMessageEditor: RichMessageEditorStub };
});

import { NewDiscussionModal } from './NewDiscussionModal';

const renderModal = (props: Partial<React.ComponentProps<typeof NewDiscussionModal>> = {}) => {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(<NewDiscussionModal projectId="p-1" onClose={onClose} onCreated={onCreated} {...props} />);
  return { onClose, onCreated };
};

const writeFirstMessage = async (text = 'Kick-off notes') => {
  await userEvent.type(screen.getByRole('textbox', { name: 'First message (visible to the client)' }), text);
};

const start = () => userEvent.click(screen.getByRole('button', { name: 'Start discussion' }));

beforeEach(() => {
  vi.clearAllMocks();
  state.audience = 'loaded';
  state.targets = [];
  state.projectOptions = {
    context: { tasks: [], files: [], approvals: [] },
    mentions: [
      { id: 'u-1', name: 'Alex Rivera' },
      { id: 'u-2', name: 'Jamie Wu' },
    ],
    members: [],
  };
  state.clientOptions = {
    mentions: [
      { id: 'u-1', name: 'Alex Rivera' },
      { id: 'u-2', name: 'Jamie Wu' },
    ],
    members: [{ id: 'm-1', name: 'Sam Patel' }],
  };
  state.startThread.mockResolvedValue({ body: { id: 'th-1' } });
  state.presign.mockResolvedValue({ body: { file_id: 'f-1', upload_url: 'https://upload.test/f-1', expires_in: 900 } });
  state.confirm.mockResolvedValue({ body: { id: 'f-1' } });
  state.upload.mockResolvedValue(undefined);
});

describe('NewDiscussionModal: who is notified', () => {
  it('notifies everyone on the project by default and says so', async () => {
    const { onCreated } = renderModal();
    expect(screen.getByText('Everyone on this project')).toBeInTheDocument();
    expect(
      screen.getByText('Everyone on the project can read this discussion. Only the people you choose here are notified.')
    ).toBeInTheDocument();

    await writeFirstMessage();
    await start();

    await waitFor(() => expect(state.startThread).toHaveBeenCalled());
    // No recipients are sent, so the server notifies the whole project.
    expect(state.startThread.mock.calls[0][0]).not.toHaveProperty('notify_contact_ids');
    expect(state.messageSuccess).toHaveBeenCalledWith('Discussion started. Client users on this project are notified.');
    expect(onCreated).toHaveBeenCalledWith({ id: 'th-1' });
  });

  it('sends only the people chosen, and names them in the confirmation', async () => {
    renderModal();

    await userEvent.click(screen.getByRole('combobox', { name: 'Notify' }));
    await userEvent.click(await screen.findByText('Jamie Wu'));
    await writeFirstMessage();
    await start();

    await waitFor(() =>
      expect(state.startThread).toHaveBeenCalledWith(
        expect.objectContaining({ project_id: 'p-1', notify_contact_ids: ['u-2'] })
      )
    );
    expect(state.messageSuccess).toHaveBeenCalledWith('Discussion started. Jamie Wu notified.');
  });

  it('starts with the person it was opened for already chosen', async () => {
    renderModal({ initialRecipientIds: ['u-1'] });

    await writeFirstMessage();
    await start();

    await waitFor(() =>
      expect(state.startThread).toHaveBeenCalledWith(expect.objectContaining({ notify_contact_ids: ['u-1'] }))
    );
  });

  it('does not send while the list of people loads, instead of notifying everyone', async () => {
    state.audience = 'loading';
    renderModal({ initialRecipientIds: ['u-1'] });

    await writeFirstMessage();
    expect(screen.getByRole('button', { name: 'Start discussion' })).toBeDisabled();
    expect(screen.queryByText('Everyone on this project')).not.toBeInTheDocument();
    await start();
    expect(state.startThread).not.toHaveBeenCalled();
  });

  it('offers a retry when the list of people cannot be loaded for a chosen person', async () => {
    state.audience = 'failed';
    renderModal({ initialRecipientIds: ['u-1'] });

    await writeFirstMessage();
    expect(screen.getByRole('button', { name: 'Start discussion' })).toBeDisabled();
    expect(screen.getByText(/Could not load the people who can be notified/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.refetchAudience).toHaveBeenCalled();
  });

  it('still notifies everyone without the list when no one was chosen', async () => {
    state.audience = 'failed';
    renderModal();

    await writeFirstMessage();
    await start();
    await waitFor(() => expect(state.startThread).toHaveBeenCalled());
    expect(state.startThread.mock.calls[0][0]).not.toHaveProperty('notify_contact_ids');
  });

  it('drops a recipient who is not on the project instead of sending them', async () => {
    renderModal({ initialRecipientIds: ['someone-on-another-project'] });

    await writeFirstMessage();
    await start();

    await waitFor(() => expect(state.startThread).toHaveBeenCalled());
    expect(state.startThread.mock.calls[0][0]).not.toHaveProperty('notify_contact_ids');
  });
});

describe('NewDiscussionModal: opened from a client or client user', () => {
  it('lists only that client’s portal projects, and only the ones the person can open', async () => {
    state.targets = [
      {
        id: 'org-1',
        name: 'Client One',
        can_message_general: false,
        active_user_count: 2,
        projects: [
          { id: 'p-1', name: 'Website redesign' },
          { id: 'p-2', name: 'Brand refresh' },
        ],
      },
    ];
    renderModal({
      projectId: undefined,
      organizationId: 'org-1',
      restrictToProjectIds: ['p-2'],
    });

    expect(state.targetsQuery).toHaveBeenCalledWith({ client_id: 'org-1' }, { skip: false });
    // One eligible project needs no choice: it is selected already.
    expect(screen.getByText('Brand refresh')).toBeInTheDocument();
    expect(screen.queryByText('Website redesign')).not.toBeInTheDocument();

    // The client goes along, so the server can refuse if the project has moved to another one.
    await writeFirstMessage();
    await start();
    await waitFor(() =>
      expect(state.startThread).toHaveBeenCalledWith(
        expect.objectContaining({ project_id: 'p-2', organization_id: 'org-1' })
      )
    );
  });

  it('defaults to General conversation when the client has no portal projects, hides attachments, and states the audience', async () => {
    state.targets = [
      {
        id: 'org-1',
        name: 'Client One',
        can_message_general: true,
        active_user_count: 2,
        projects: [],
      },
    ];
    renderModal({ projectId: undefined, organizationId: 'org-1' });

    expect(screen.getByText('General conversation')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'About' })).not.toBeInTheDocument();
    expect(
      screen.getByText('Everyone with portal access at this client can read this (Alex, Jamie).')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('attachment-input')).not.toBeInTheDocument();
    expect(
      screen.getByText('Files can only be attached to project discussions.')
    ).toBeInTheDocument();

    await writeFirstMessage('Welcome aboard');
    await start();

    await waitFor(() => expect(state.startThread).toHaveBeenCalled());
    const payload = state.startThread.mock.calls[0][0];
    expect(payload).toEqual({
      organization_id: 'org-1',
      context: { type: 'client', ref_id: null },
      message: '<p>Welcome aboard</p>',
    });
    expect(payload).not.toHaveProperty('project_id');
    expect(payload).not.toHaveProperty('attachment_file_ids');
    expect(state.messageSuccess).toHaveBeenCalledWith(
      'Discussion started. Everyone with portal access at this client is notified.'
    );
  });

  it('shows General conversation as the first choice when the client also has portal projects', async () => {
    state.targets = [
      {
        id: 'org-1',
        name: 'Client One',
        can_message_general: true,
        active_user_count: 2,
        projects: [
          { id: 'p-1', name: 'Website redesign' },
          { id: 'p-2', name: 'Brand refresh' },
        ],
      },
    ];
    renderModal({ projectId: undefined, organizationId: 'org-1' });

    await userEvent.click(screen.getByRole('combobox', { name: 'Project' }));
    await screen.findByText('Website redesign');
    const options = Array.from(document.querySelectorAll('.ant-select-item-option'));
    expect(options[0]).toHaveTextContent('General conversation');
    expect(options[1]).toHaveTextContent('Website redesign');
    expect(options[2]).toHaveTextContent('Brand refresh');
  });

  it('shows an empty message and keeps Start disabled for a member with no targets', () => {
    state.targets = [];
    renderModal({ projectId: undefined, organizationId: undefined });

    expect(
      screen.getByText('You do not have any clients or portal projects you can start a discussion with.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start discussion' })).toBeDisabled();
  });
});

describe('NewDiscussionModal: a project that moves to another client while writing', () => {
  it('sends the client the project had when it was chosen', async () => {
    state.targets = [
      {
        id: 'org-1',
        name: 'Client One',
        can_message_general: false,
        active_user_count: 1,
        projects: [{ id: 'p-1', name: 'Website redesign' }],
      },
    ];
    const props = { onClose: vi.fn(), onCreated: vi.fn() };
    const { rerender } = render(<NewDiscussionModal {...props} />);
    await writeFirstMessage();

    state.targets = [
      {
        id: 'org-2',
        name: 'Client Two',
        can_message_general: false,
        active_user_count: 1,
        projects: [{ id: 'p-1', name: 'Website redesign' }],
      },
    ];
    rerender(<NewDiscussionModal {...props} />);
    await start();

    await waitFor(() =>
      expect(state.startThread).toHaveBeenCalledWith(expect.objectContaining({ organization_id: 'org-1' }))
    );
  });
});

describe('NewDiscussionModal: attachments', () => {
  it('uploads a chosen file to the project and sends its id with the first message', async () => {
    renderModal();
    await writeFirstMessage();

    const file = new File(['hello'], 'brief.pdf', { type: 'application/pdf' });
    await userEvent.upload(screen.getByTestId('attachment-input'), file);

    expect(await screen.findByText('brief.pdf')).toBeInTheDocument();
    await waitFor(() => expect(state.confirm).toHaveBeenCalledWith({ projectId: 'p-1', fileId: 'f-1' }));
    expect(state.presign).toHaveBeenCalledWith({
      projectId: 'p-1',
      body: expect.objectContaining({ filename: 'brief.pdf', category: 'Supporting Document' }),
    });
    expect(state.upload).toHaveBeenCalledWith('https://upload.test/f-1', file, expect.any(Function));

    await start();
    await waitFor(() => expect(state.startThread).toHaveBeenCalledWith(expect.objectContaining({ attachment_file_ids: ['f-1'] })));
  });

  it('does not upload a blocked file type', async () => {
    renderModal();
    await userEvent.upload(screen.getByTestId('attachment-input'), new File(['x'], 'run.exe', { type: 'application/x-msdownload' }));

    expect(state.presign).not.toHaveBeenCalled();
    expect(screen.queryByText('run.exe')).not.toBeInTheDocument();
  });
});
