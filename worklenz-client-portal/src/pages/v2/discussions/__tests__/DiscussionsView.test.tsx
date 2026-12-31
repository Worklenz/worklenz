import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderPortal } from '@/test/renderPortal';
import { fakeFetch } from '@/test/fakeApi/fakeFetch';
import { clientPortalV2Api } from '@/store/api-v2';
import type { ClientThreadV2 } from '@/types/v2';
import DiscussionsPage from '../../DiscussionsPage';
import ProjectWorkspacePage from '../../ProjectWorkspacePage';

const setViewport = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  window.dispatchEvent(new Event('resize'));
};

const makeThread = (
  id: string,
  refNo: string,
  label: string,
  text: string,
  opts?: { unread?: boolean; projectId?: string | null; projectName?: string | null; type?: ClientThreadV2['context']['type'] }
): ClientThreadV2 => ({
  id,
  ref_no: refNo,
  project_id: opts?.projectId === undefined ? 'p1' : opts.projectId,
  project_name: opts?.projectName === undefined ? 'Brand Refresh' : opts.projectName,
  context: { type: opts?.type ?? 'project', label, ref_id: null },
  messages: [
    {
      id: `${id}-m1`,
      author: 'Staff Member',
      side: 'internal',
      mine: false,
      visibility: 'client',
      text: `<p>${text}</p>`,
      at: '2026-06-02T08:00:00Z',
      mentions: [],
    },
  ],
  unread: opts?.unread ?? false,
});

describe('DiscussionsView thread selection stability', () => {
  const originalWidth = window.innerWidth;

  afterEach(() => {
    setViewport(originalWidth);
    vi.restoreAllMocks();
  });

  it('keeps the auto-opened conversation open when staff write in another thread, preserving draft and unread state', async () => {
    setViewport(1280);
    const threadA = makeThread('th-a', 'DS-101', 'Alpha topic', 'Initial message in Alpha', { unread: false });
    const threadB = makeThread('th-b', 'DS-102', 'Beta topic', 'Initial message in Beta', { unread: true });

    let serverThreads: ClientThreadV2[] = [threadA, threadB];
    const readCalls: string[] = [];

    const { store } = renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions',
      scenario: { userId: 'u-jamie' },
    });

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(req.url);
      if (req.method === 'GET' && url.pathname === '/api/client-portal/v2/threads') {
        return new Response(JSON.stringify({ done: true, body: serverThreads, message: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const readMatch = url.pathname.match(/^\/api\/client-portal\/v2\/threads\/([^/]+)\/read$/);
      if (req.method === 'POST' && readMatch) {
        readCalls.push(readMatch[1]);
        return new Response(JSON.stringify({ done: true, body: null, message: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return fakeFetch(req);
    });

    const log = await screen.findByRole('log', { name: 'Messages' });
    expect(within(log).getByText('Initial message in Alpha')).toBeInTheDocument();

    const composer = await screen.findByRole('textbox', { name: /Reply to the team/ });
    await userEvent.type(composer, 'Unfinished draft in Alpha');
    expect(composer).toHaveValue('Unfinished draft in Alpha');

    // Staff posts in Beta so Beta becomes the latest thread returned first by the API.
    const updatedBeta: ClientThreadV2 = {
      ...threadB,
      unread: true,
      messages: [
        ...threadB.messages,
        {
          id: 'th-b-m2',
          author: 'Staff Member',
          side: 'internal',
          mine: false,
          visibility: 'client',
          text: '<p>New staff reply in Beta</p>',
          at: '2026-06-02T09:00:00Z',
          mentions: [],
        },
      ],
    };
    serverThreads = [updatedBeta, threadA];

    await act(async () => {
      store.dispatch(clientPortalV2Api.util.invalidateTags(['V2Threads']));
    });

    // List reflects Beta at the top, but Alpha stays open with the draft intact and Beta stays unread.
    await waitFor(() => {
      const items = within(screen.getByRole('list', { name: 'All discussions' })).getAllByRole('listitem');
      expect(within(items[1]).getByText('Beta topic')).toBeInTheDocument();
    });
    const logAfterRefetch = screen.getByRole('log', { name: 'Messages' });
    expect(within(logAfterRefetch).getByText('Initial message in Alpha')).toBeInTheDocument();
    expect(within(logAfterRefetch).queryByText('New staff reply in Beta')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Reply to the team/ })).toHaveValue('Unfinished draft in Alpha');
    expect(readCalls).not.toContain('th-b');

    // Clicking Beta explicitly switches to Beta and marks it read.
    const betaButton = within(screen.getByRole('list', { name: 'All discussions' })).getByRole('button', { name: /Beta topic/ });
    await userEvent.click(betaButton);

    await waitFor(() => {
      expect(within(screen.getByRole('log', { name: 'Messages' })).getByText('New staff reply in Beta')).toBeInTheDocument();
    });
    await waitFor(() => expect(readCalls).toContain('th-b'));
  });

  it('switches to the next latest conversation if the auto-opened conversation disappears', async () => {
    setViewport(1280);
    const threadA = makeThread('th-a', 'DS-101', 'Alpha topic', 'Initial message in Alpha');
    const threadB = makeThread('th-b', 'DS-102', 'Beta topic', 'Initial message in Beta');

    let serverThreads: ClientThreadV2[] = [threadA, threadB];

    const { store } = renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions',
      scenario: { userId: 'u-jamie' },
    });

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(req.url);
      if (req.method === 'GET' && url.pathname === '/api/client-portal/v2/threads') {
        return new Response(JSON.stringify({ done: true, body: serverThreads, message: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return fakeFetch(req);
    });

    expect(await within(await screen.findByRole('log', { name: 'Messages' })).findByText('Initial message in Alpha')).toBeInTheDocument();

    serverThreads = [threadB];
    await act(async () => {
      store.dispatch(clientPortalV2Api.util.invalidateTags(['V2Threads']));
    });

    await waitFor(() => {
      expect(within(screen.getByRole('log', { name: 'Messages' })).getByText('Initial message in Beta')).toBeInTheDocument();
    });
  });

  it('keeps the General placeholder open and preserves its draft when staff post in another thread', async () => {
    setViewport(1280);
    let serverThreads: ClientThreadV2[] = [];
    const readCalls: string[] = [];

    const { store } = renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions',
      scenario: { userId: 'u-jamie' },
    });

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(req.url);
      if (req.method === 'GET' && url.pathname === '/api/client-portal/v2/threads') {
        return new Response(JSON.stringify({ done: true, body: serverThreads, message: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const readMatch = url.pathname.match(/^\/api\/client-portal\/v2\/threads\/([^/]+)\/read$/);
      if (req.method === 'POST' && readMatch) {
        readCalls.push(readMatch[1]);
        return new Response(JSON.stringify({ done: true, body: null, message: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return fakeFetch(req);
    });

    const composer = await screen.findByRole('textbox', { name: /Reply to the team/ });
    await userEvent.type(composer, 'Draft for general');

    serverThreads = [makeThread('th-proj', 'DS-201', 'Project topic', 'Staff opened a project thread', { unread: true })];
    await act(async () => {
      store.dispatch(clientPortalV2Api.util.invalidateTags(['V2Threads']));
    });

    await waitFor(() => {
      expect(screen.getByText('Project topic')).toBeInTheDocument();
    });
    expect(screen.getByRole('textbox', { name: /Reply to the team/ })).toHaveValue('Draft for general');
    expect(readCalls).not.toContain('th-proj');
  });

  it('keeps the auto-opened conversation stable inside a project Discussions tab', async () => {
    setViewport(1280);
    const threadA = makeThread('th-p1-a', 'DS-301', 'Design review', 'First design note');
    const threadB = makeThread('th-p1-b', 'DS-302', 'Copy review', 'First copy note', { unread: true });

    let serverThreads: ClientThreadV2[] = [threadA, threadB];

    const { store } = renderPortal(<ProjectWorkspacePage />, {
      path: '/projects/:projectId/:tab?',
      route: '/projects/p1/discussions',
      scenario: { userId: 'u-alex' },
    });

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(req.url);
      if (req.method === 'GET' && url.pathname === '/api/client-portal/v2/threads') {
        return new Response(JSON.stringify({ done: true, body: serverThreads, message: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return fakeFetch(req);
    });

    expect(await within(await screen.findByRole('log', { name: 'Messages' })).findByText('First design note')).toBeInTheDocument();
    const composer = await screen.findByRole('textbox', { name: /Reply to the team/ });
    await userEvent.type(composer, 'Project draft');

    serverThreads = [
      {
        ...threadB,
        messages: [
          ...threadB.messages,
          {
            id: 'th-p1-b-m2',
            author: 'Staff Member',
            side: 'internal',
            mine: false,
            visibility: 'client',
            text: '<p>Updated copy note</p>',
            at: '2026-06-02T09:00:00Z',
            mentions: [],
          },
        ],
      },
      threadA,
    ];
    await act(async () => {
      store.dispatch(clientPortalV2Api.util.invalidateTags(['V2Threads']));
    });

    await waitFor(() => {
      const items = within(screen.getByRole('list', { name: 'All discussions' })).getAllByRole('listitem');
      expect(within(items[0]).getByText('Copy review')).toBeInTheDocument();
    });
    expect(within(screen.getByRole('log', { name: 'Messages' })).getByText('First design note')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Reply to the team/ })).toHaveValue('Project draft');
  });

  it('keeps phone view on the list landing view without auto-opening or marking unread threads read', async () => {
    setViewport(390);
    const readCalls: string[] = [];

    renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions',
      scenario: { userId: 'u-alex' },
    });

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(req.url);
      const readMatch = url.pathname.match(/^\/api\/client-portal\/v2\/threads\/([^/]+)\/read$/);
      if (req.method === 'POST' && readMatch) {
        readCalls.push(readMatch[1]);
      }
      return fakeFetch(req);
    });

    const list = await screen.findByRole('list', { name: 'All discussions' });
    expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(1);
    expect(screen.queryByRole('log', { name: 'Messages' })).not.toBeInTheDocument();
    expect(readCalls).toHaveLength(0);
  });

  it('opens the thread requested in the URL even when another thread is latest', async () => {
    setViewport(1280);
    renderPortal(<DiscussionsPage />, {
      path: '/discussions',
      route: '/discussions?thread=th-general',
      scenario: { userId: 'u-alex' },
    });

    const log = await screen.findByRole('log', { name: 'Messages' });
    expect(await within(log).findByText(/Welcome to your General conversation/)).toBeInTheDocument();
  });
});
