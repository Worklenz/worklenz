import { cleanup, render, screen } from '@testing-library/react';
import { ConfigProvider, theme } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { teamDocumentsApiService } from '@/api/projects/docs/team-documents.api.service';

import { DocsShareModal } from './DocsShareModal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string; projectName?: string }) =>
      options.projectName
        ? options.defaultValue.replace('{{projectName}}', options.projectName)
        : options.defaultValue,
  }),
}));

vi.mock('@/api/projects/docs/team-documents.api.service', () => ({
  teamDocumentsApiService: {
    getShare: vi.fn(),
    updateShare: vi.fn(),
    regenerateShare: vi.fn(),
  },
}));

beforeEach(() => {
  vi.mocked(teamDocumentsApiService.getShare).mockResolvedValue({
    done: true,
    body: {
      enabled: false,
      token: null,
      permission: 'view',
      expires_at: null,
    },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe.each([false, true])('DocsShareModal with dark theme = %s', dark => {
  const renderModal = (projectId: string | null, projectName?: string | null) =>
    render(
      <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm }}>
        <DocsShareModal
          documentId="doc-1"
          projectId={projectId}
          projectName={projectName}
          open
          onClose={vi.fn()}
          onSharedChange={vi.fn()}
        />
      </ConfigProvider>
    );

  it('explains team-wide access and connect-to-project option for standalone docs', async () => {
    renderModal(null);
    expect(
      await screen.findByText(
        'Public link is off. Everyone on your team (except guests) can view this page, and members with edit access can edit it. Connect it to a project to limit access.'
      )
    ).toBeInTheDocument();
  });

  it('explains named project access when the doc belongs to a project', async () => {
    renderModal('proj-1', 'Client Portal v2');
    expect(
      await screen.findByText(
        'Public link is off. Only people with access to Client Portal v2 (except guests) can view this page, and members with edit access can edit it.'
      )
    ).toBeInTheDocument();
  });

  it('falls back to generic project wording when project name is unavailable', async () => {
    renderModal('proj-1', null);
    expect(
      await screen.findByText(
        'Public link is off. Only people with access to this project (except guests) can view this page, and members with edit access can edit it.'
      )
    ).toBeInTheDocument();
  });

  it('shows public link help when sharing is enabled', async () => {
    vi.mocked(teamDocumentsApiService.getShare).mockResolvedValueOnce({
      done: true,
      body: {
        enabled: true,
        token: 'abc-123',
        permission: 'view',
        expires_at: null,
      },
    });
    renderModal(null);
    expect(
      await screen.findByText(
        'No sign-in needed. Names of mentioned people and tasks stay hidden. Subpages are not included.'
      )
    ).toBeInTheDocument();
  });
});
