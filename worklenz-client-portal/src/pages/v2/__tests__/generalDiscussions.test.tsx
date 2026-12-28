import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderPortal } from '@/test/renderPortal';
import { fakeFetch } from '@/test/fakeApi/fakeFetch';
import * as apiV2 from '@/store/api-v2';
import type { ClientThreadV2 } from '@/types/v2';
import DiscussionsPage from '../DiscussionsPage';
import ProjectWorkspacePage from '../ProjectWorkspacePage';
import NotificationsPage from '../NotificationsPage';

const setViewport = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  window.dispatchEvent(new Event('resize'));
};

describe('General conversation', () => {
  const originalWidth = window.innerWidth;

  afterEach(() => {
    setViewport(originalWidth);
    vi.restoreAllMocks();
  });

  it('is shown first on the main Discussions page even with no projects and no messages yet', async () => {
    const emptyThreads = () => new Response(JSON.stringify({ done: true, body: [], message: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions',
      scenario: { userId: 'u-jamie', removedProjects: { 'u-jamie': ['p1', 'p7'] } },
    });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith('/api/client-portal/v2/threads')) return emptyThreads();
      return fakeFetch(input, init);
    });

    const list = await screen.findByRole('list', { name: 'All discussions' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(within(items[0]).getByText('General conversation')).toBeInTheDocument();
    expect(
      within(items[0]).getByText('For anything not about one project. Everyone from your company with portal access can read it.')
    ).toBeInTheDocument();
    expect(screen.queryByText('No discussions yet')).not.toBeInTheDocument();
  });

  it('sends the first message with context { type: "client", ref_id: null }, opens the created thread, and hides the attach button', async () => {
    const postedBodies: Array<Record<string, unknown>> = [];
    let createdThread: ClientThreadV2 | null = null;

    renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions',
      scenario: { userId: 'u-jamie', removedProjects: { 'u-jamie': ['p1', 'p7'] } },
    });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(req.url);
      if (req.method === 'GET' && url.pathname === '/api/client-portal/v2/threads') {
        return new Response(
          JSON.stringify({ done: true, body: createdThread ? [createdThread] : [], message: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (req.method === 'POST' && url.pathname === '/api/client-portal/v2/threads/comments') {
        const body = (await req.clone().json()) as Record<string, unknown>;
        postedBodies.push(body);
        createdThread = {
          id: 'th-gen-new',
          ref_no: 'DS-000999',
          project_id: null,
          project_name: null,
          context: { type: 'client', label: 'General', ref_id: null },
          messages: [
            {
              id: 'm-new-1',
              author: 'Jamie Wu',
              side: 'client',
              mine: true,
              visibility: 'client',
              text: String(body.text ?? ''),
              at: new Date().toISOString(),
              mentions: [],
            },
          ],
          unread: false,
        };
        return new Response(
          JSON.stringify({ done: true, body: { thread_id: 'th-gen-new' }, message: 'Comment sent' }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return fakeFetch(req);
    });

    const box = await screen.findByRole('textbox', { name: /Reply to the team/ });
    expect(screen.queryByRole('button', { name: 'Attach files' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('attachment-input')).not.toBeInTheDocument();
    expect(screen.getByText('Visible to your team and everyone from your company with portal access')).toBeInTheDocument();

    await userEvent.type(box, 'Hello everyone from onboarding');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(postedBodies).toHaveLength(1));
    expect(postedBodies[0]).toEqual({
      context: { type: 'client', ref_id: null },
      text: '<p>Hello everyone from onboarding</p>',
    });
    expect(postedBodies[0].project_id).toBeUndefined();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/discussions?thread=th-gen-new'));
    expect(await screen.findByText('DS-000999')).toBeInTheDocument();
  });

  it('shows the Viewer notice and no attach button on the General conversation even with no projects', async () => {
    renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions',
      scenario: { userId: 'u-sam', removedProjects: { 'u-sam': ['p1', 'p7'] } },
    });

    expect(await screen.findByText("Client Viewers can read discussions but can't reply.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach files' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
  });

  it('supports client_only replies and keeps the attach button hidden on an existing General thread', async () => {
    renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions?thread=th-general',
      scenario: { userId: 'u-jamie' },
    });

    const log = await screen.findByRole('log', { name: 'Messages' });
    expect(await within(log).findByText(/Welcome to your General conversation/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach files' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open this project' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: 'Client users only' }));
    expect(screen.getByText(/Only people from your company with portal access can see this/)).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: /Write to your colleagues/ }), 'Internal note for our company');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await within(log).findByText(/Internal note for our company/)).toBeInTheDocument();
    expect(screen.getByText(/your team cannot see this/i)).toBeInTheDocument();
  });

  it('does not show the General conversation inside a project Discussions tab', async () => {
    renderPortal(<ProjectWorkspacePage />, {
      path: '/projects/:projectId/:tab?',
      route: '/projects/p1/discussions',
      scenario: { userId: 'u-alex' },
    });

    const list = await screen.findByRole('list', { name: 'All discussions' });
    expect(within(list).queryByText('General conversation')).not.toBeInTheDocument();
  });

  it('offers General conversation in NewDiscussionModal and hides About and attach button when chosen', async () => {
    renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions',
      scenario: { userId: 'u-jamie', removedProjects: { 'u-jamie': ['p1', 'p7'] } },
    });

    await userEvent.click(await screen.findByRole('button', { name: 'New discussion' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('General conversation')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('About')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Attach files' })).not.toBeInTheDocument();

    await userEvent.type(within(dialog).getByRole('textbox'), 'Billing question from modal');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start discussion' }));
    await waitFor(() => expect(screen.getAllByText(/Billing question from modal/).length).toBeGreaterThan(0));
  });

  it('opens a notification target without a project at /discussions?thread=:id', async () => {
    vi.spyOn(apiV2, 'useGetNotificationsV2Query').mockReturnValue({
      data: {
        items: [
          {
            id: 'n-gen',
            type: 'Comment',
            title: 'New message in General',
            body: 'Check our onboarding checklist.',
            at: new Date().toISOString(),
            unread: true,
            emailed: false,
            target: { page: 'thread', projectId: null, id: 'th-general' },
          },
        ],
        unread_count: 1,
      },
      isLoading: false,
      isSuccess: true,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof apiV2.useGetNotificationsV2Query>);

    renderPortal(<NotificationsPage />, {
      path: '/notifications',
      route: '/notifications',
      scenario: { userId: 'u-alex' },
    });

    await userEvent.click(await screen.findByText('New message in General'));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/discussions?thread=th-general'));
  });

  it('shows General conversation first on a 390px phone viewport and navigates back to the list', async () => {
    setViewport(390);
    renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions',
      scenario: { userId: 'u-jamie' },
    });

    const list = await screen.findByRole('list', { name: 'All discussions' });
    const firstItem = within(list).getAllByRole('listitem')[0];
    expect(within(firstItem).getByText('General conversation')).toBeInTheDocument();

    await userEvent.click(within(firstItem).getByRole('button'));
    const log = await screen.findByRole('log', { name: 'Messages' });
    expect(await within(log).findByText(/Welcome to your General conversation/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach files' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Back to discussions' }));
    expect(await screen.findByRole('list', { name: 'All discussions' })).toBeInTheDocument();
  });
});
