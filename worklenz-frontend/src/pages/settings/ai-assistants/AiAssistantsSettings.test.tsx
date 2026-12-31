import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { mcpConnectionsApiService } from '@/api/mcp/mcp-connections.api.service';
import AiAssistantsSettings from './AiAssistantsSettings';

const mocks = vi.hoisted(() => ({
  t: (_key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? _key,
  track: () => undefined,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: mocks.track }),
}));
vi.mock('@/api/mcp/mcp-connections.api.service', () => ({
  mcpConnectionsApiService: { list: vi.fn(), revoke: vi.fn() },
}));

const payload = (...names: string[]) =>
  ({
    done: true,
    body: {
      mcp_url: 'https://api.example.com/mcp',
      can_use_mcp: true,
      is_guest: false,
      is_admin: false,
      workspace_name: 'Acme',
      my_connections: names.map(name => ({
        id: name,
        client_name: name,
        scopes: ['read'],
        created_at: '2026-01-01T00:00:00.000Z',
        last_used_at: null,
        refresh_token_expires_at: '2026-02-01T00:00:00.000Z',
      })),
      workspace_connections: [],
    },
  }) as never;

const deferred = () => {
  let resolve!: (value: never) => void;
  const promise = new Promise<never>(done => (resolve = done));
  return { promise, resolve };
};

describe('AiAssistantsSettings', () => {
  it('ignores a background check that answers after a newer full refresh', async () => {
    const refresh = deferred();
    const check = deferred();
    vi.mocked(mcpConnectionsApiService.list)
      .mockResolvedValueOnce(payload('Revoked app'))
      .mockReturnValueOnce(refresh.promise)
      .mockReturnValueOnce(check.promise);
    vi.mocked(mcpConnectionsApiService.revoke).mockResolvedValue({ done: true } as never);

    render(<AiAssistantsSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Revoked app' }));
    const confirm = await screen.findAllByRole('button', { name: 'Revoke' });
    await act(async () => {
      fireEvent.click(confirm[confirm.length - 1]);
    });
    // The guide's first check starts while the refresh after revoking is still running.
    fireEvent.click(screen.getAllByRole('button', { name: /Connect an assistant/ })[0]);
    expect(mcpConnectionsApiService.list).toHaveBeenCalledTimes(3);

    await act(async () => refresh.resolve(payload('Kept app')));
    await act(async () => check.resolve(payload('Revoked app')));

    expect(screen.getByText('Kept app')).toBeInTheDocument();
    expect(screen.getByText('BETA')).toBeInTheDocument();
    expect(
      screen.getByText(/Included on Free, Pro, and Business cloud plans\. Daily call limits/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Project budget and finance details require the Business plan\./)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revoke Revoked app' })).not.toBeInTheDocument();
  });

  it('shows plan-unavailable copy without Business Plan Required when MCP is blocked', async () => {
    vi.mocked(mcpConnectionsApiService.list).mockResolvedValueOnce({
      done: true,
      body: {
        mcp_url: 'https://api.example.com/mcp',
        can_use_mcp: false,
        is_guest: false,
        is_admin: false,
        workspace_name: 'Acme',
        my_connections: [],
        workspace_connections: [],
      },
    } as never);

    render(<AiAssistantsSettings />);

    expect(await screen.findByText('AI Assistants Unavailable')).toBeInTheDocument();
    expect(
      screen.getByText(/Core MCP access is included on Free, Pro, and Business cloud plans\./)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Business Plan Required/i)).not.toBeInTheDocument();
  });
});
