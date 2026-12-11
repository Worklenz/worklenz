import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IMcpConnection } from '@/types/mcp/mcp-oauth.types';
import ConnectGuideModal from './ConnectGuideModal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string; client?: string }) =>
      options.defaultValue.replace('{{client}}', options.client ?? ''),
  }),
}));

const mcpUrl = 'https://api.example.com/mcp';

const handlers = {
  onClose: vi.fn(),
  onCopyUrl: vi.fn(),
  onCopyName: vi.fn(),
  onCopySnippet: vi.fn(),
  onSelectClient: vi.fn(),
  onOpenInstallLink: vi.fn(),
  onCopyPrompt: vi.fn(),
  onOpenTopic: vi.fn(),
};

const renderModal = (
  url = mcpUrl,
  newConnection: IMcpConnection | null = null,
  existingConnections?: IMcpConnection[]
) =>
  render(
    <ConnectGuideModal
      open
      mcpUrl={url}
      newConnection={newConnection}
      existingConnections={existingConnections}
      {...handlers}
    />
  );

describe('ConnectGuideModal', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the server URL and copies the Claude Code command', () => {
    renderModal();

    expect(screen.getByDisplayValue(mcpUrl)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Copy URL/ }));
    expect(handlers.onCopyUrl).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));
    expect(handlers.onSelectClient).toHaveBeenCalledWith('claude-code');
    expect(screen.getByText(/choose Authenticate/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Copy$/ }));
    expect(handlers.onCopySnippet).toHaveBeenCalledWith(
      'claude_code',
      `claude mcp add --transport http worklenz ${mcpUrl}`
    );
  });

  it('links to Claude with the name and URL filled in', () => {
    renderModal();

    expect(screen.getByRole('link', { name: /Add to Claude/ })).toHaveAttribute(
      'href',
      'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Worklenz&connectorUrl=https%3A%2F%2Fapi.example.com%2Fmcp'
    );
  });

  it('offers one-click links for Cursor and VS Code', () => {
    renderModal();

    for (const app of ['Cursor', 'VS Code']) {
      fireEvent.click(screen.getByRole('button', { name: app }));
      fireEvent.click(screen.getByRole('link', { name: new RegExp(`Add to ${app}`) }));
    }

    expect(handlers.onOpenInstallLink.mock.calls).toEqual([['cursor'], ['vscode']]);
  });

  it('offers only the manual Claude steps for a local URL', () => {
    renderModal('http://localhost:3000/mcp');

    expect(screen.queryByRole('link', { name: /Add to Claude/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Add custom connector/)).toBeInTheDocument();
  });

  it('suggests only read prompts after a read-only connection', () => {
    renderModal(mcpUrl, { id: '1', client_name: 'Claude', scopes: ['read'] } as IMcpConnection);

    expect(screen.getByText('Claude is connected')).toBeInTheDocument();
    expect(screen.getByText("What's overdue or due this week?")).toBeInTheDocument();
    expect(screen.queryByText(/Log 2 hours/)).not.toBeInTheDocument();
  });

  it('suggests write prompts after a read and write connection', () => {
    renderModal(mcpUrl, {
      id: '1',
      client_name: 'Claude',
      scopes: ['read', 'write'],
    } as IMcpConnection);

    expect(screen.getByText(/Log 2 hours/)).toBeInTheDocument();
  });

  it('shows an already-connected notice instead of the waiting banner when the selected assistant is connected', () => {
    renderModal(mcpUrl, null, [
      { id: '1', client_name: 'ChatGPT', scopes: ['read'] } as IMcpConnection,
    ]);

    expect(screen.queryByText(/ChatGPT is already connected/)).not.toBeInTheDocument();
    expect(screen.getByText(/Waiting for your assistant to connect/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'ChatGPT' }));
    expect(screen.getByText(/ChatGPT is already connected/)).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for your assistant to connect/)).not.toBeInTheDocument();
  });

  it('renders an icon for every assistant option', () => {
    renderModal();

    for (const label of ['Claude', 'Claude Code', 'ChatGPT', 'Cursor', 'VS Code', 'Other']) {
      const button = screen.getByRole('button', { name: label });
      expect(button.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
    }
  });
});
