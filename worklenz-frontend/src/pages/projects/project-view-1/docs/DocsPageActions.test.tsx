import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EMPTY_MENTIONS, IProjectDocument } from '@/types/project/project-documents.types';

import { useDocsPageActions } from './DocsPageActions';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string; status?: string }) =>
      options.status ? options.defaultValue.replace('{{status}}', options.status) : options.defaultValue,
  }),
}));

vi.mock('@/api/projects/docs/team-documents.api.service', () => ({
  teamDocumentsApiService: {
    getShare: vi.fn(),
    updateShare: vi.fn(),
    regenerateShare: vi.fn(),
    move: vi.fn(),
  },
}));

afterEach(cleanup);

const baseDocument: IProjectDocument = {
  id: 'doc-1',
  project_id: null,
  parent_id: null,
  title: 'Team Spec',
  position: 0,
  updated_at: '2026-12-21T00:00:00Z',
  updated_by_name: null,
  created_at: '2026-12-21T00:00:00Z',
  created_by: 'user-1',
  updated_by: 'user-1',
  content: { version: 2, sections: [] },
  mentions: EMPTY_MENTIONS,
  is_shared: false,
  can_manage: true,
};

const Harness = ({
  document,
  projectName,
}: {
  document: IProjectDocument;
  projectName?: string | null;
}) => {
  const { projectControl, shareButton, menuItems, modals } = useDocsPageActions({
    document,
    pages: [
      {
        id: document.id,
        project_id: document.project_id,
        parent_id: null,
        title: document.title,
        position: 0,
        updated_at: document.updated_at,
        updated_by_name: null,
        project_name: projectName ?? null,
        project_color: '#1890ff',
      },
    ],
    projectName,
    beforeMove: async () => true,
    onMoved: vi.fn(),
    onSharedChange: vi.fn(),
    onRestored: vi.fn(),
  });

  return (
    <div>
      {projectControl}
      {shareButton}
      <span data-testid="menu-count">{menuItems?.length ?? 0}</span>
      {modals}
    </div>
  );
};

describe('useDocsPageActions', () => {
  it('uses ShareAltOutlined and hides the status dot when not shared', () => {
    const { container } = render(<Harness document={baseDocument} />);
    const shareButton = screen.getByRole('button', { name: 'Share, currently Not shared' });
    expect(shareButton.querySelector('.anticon-share-alt')).toBeInTheDocument();
    expect(shareButton.querySelector('.anticon-link')).not.toBeInTheDocument();
    expect(container.querySelector('.docs-share-dot')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect to project' })).toBeInTheDocument();
    expect(screen.getByTestId('menu-count')).toHaveTextContent('1');
  });

  it('shows the inline green dot when shared and displays project name chip for project docs', () => {
    const { container } = render(
      <Harness
        document={{ ...baseDocument, project_id: 'proj-1', is_shared: true }}
        projectName="Client Portal v2"
      />
    );
    const shareButton = screen.getByRole('button', { name: 'Share, currently Shared' });
    expect(shareButton.querySelector('.anticon-share-alt')).toBeInTheDocument();
    expect(container.querySelector('.docs-share-dot')).toBeInTheDocument();
    expect(container.querySelector('.ant-badge-dot')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change project' })).toHaveTextContent(
      'Client Portal v2'
    );
  });

  it('hides share and project controls when user cannot manage the page', () => {
    render(<Harness document={{ ...baseDocument, can_manage: false }} />);
    expect(screen.queryByRole('button', { name: /Share/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect to project' })).not.toBeInTheDocument();
    expect(screen.getByTestId('menu-count')).toHaveTextContent('1');
  });
});
