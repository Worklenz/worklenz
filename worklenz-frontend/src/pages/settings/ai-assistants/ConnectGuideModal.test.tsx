import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import ConnectGuideModal from './ConnectGuideModal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string }) => options.defaultValue,
  }),
}));

const mcpUrl = 'https://api.example.com/mcp';

describe('ConnectGuideModal', () => {
  it('shows the server URL and copies the Claude Code command', () => {
    const onCopyUrl = vi.fn();
    const onCopySnippet = vi.fn();
    render(
      <ConnectGuideModal
        open
        mcpUrl={mcpUrl}
        onClose={vi.fn()}
        onCopyUrl={onCopyUrl}
        onCopyName={vi.fn()}
        onCopySnippet={onCopySnippet}
      />
    );

    expect(screen.getByDisplayValue(mcpUrl)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Copy URL/ }));
    expect(onCopyUrl).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: 'Claude Code' }));
    expect(screen.getByText(/choose Authenticate/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Copy$/ }));
    expect(onCopySnippet).toHaveBeenCalledWith(
      'claude_code',
      `claude mcp add --transport http worklenz ${mcpUrl}`
    );
  });
});
