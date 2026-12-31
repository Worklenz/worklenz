import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { teamDocumentsApiService } from '@/api/projects/docs/team-documents.api.service';
import { EMPTY_MENTIONS, IDocumentShare, IProjectDocument } from '@/types/project/project-documents.types';
import { IServerResponse } from '@/types/common.types';

import { useDocsPageActions } from './DocsPageActions';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string; status?: string; projectName?: string }) =>
      options.defaultValue
        .replace('{{status}}', options.status ?? '{{status}}')
        .replace('{{projectName}}', options.projectName ?? '{{projectName}}'),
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

let closeHistory: () => void;
vi.mock('./DocsVersionHistory', () => ({
  DocsVersionHistory: ({ onClose }: { onClose: () => void }) => {
    closeHistory = onClose;
    return <div role="dialog">Version history</div>;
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
  summaryProjectId,
  summaryProjectName,
  onSharedChange = vi.fn(),
  beforeMove = async () => true,
  reloadToken = 0,
}: {
  reloadToken?: number;
  beforeMove?: () => Promise<boolean>;
  document: IProjectDocument;
  projectName?: string | null;
  summaryProjectId?: string | null;
  summaryProjectName?: string | null;
  onSharedChange?: (documentId: string, shared: boolean) => void;
}) => {
  const { projectControl, shareButton, menuItems, modals } = useDocsPageActions({
    document,
    pages: [
      {
        id: document.id,
        project_id: summaryProjectId === undefined ? document.project_id : summaryProjectId,
        parent_id: null,
        title: document.title,
        position: 0,
        updated_at: document.updated_at,
        updated_by_name: null,
        project_name: summaryProjectName === undefined ? (projectName ?? null) : summaryProjectName,
        project_color: '#1890ff',
      },
    ],
    projectName,
    beforeMove,
    reloadToken,
    onMoved: vi.fn(),
    onSharedChange,
    onRestored: vi.fn(),
  });

  return (
    <div>
      {projectControl}
      {shareButton}
      {menuItems?.map(item =>
        item && 'onClick' in item ? (
          <button key={item.key} onClick={() => item.onClick?.({} as never)}>
            history
          </button>
        ) : null
      )}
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

  it('decodes the project name in the header chip and share dialog', async () => {
    vi.mocked(teamDocumentsApiService.getShare).mockResolvedValue({
      done: true,
      body: { enabled: false, token: null, permission: 'view', expires_at: null },
    });
    render(
      <Harness
        document={{ ...baseDocument, project_id: 'proj-1' }}
        projectName="Design &amp; Creation"
      />
    );
    expect(screen.getByRole('button', { name: 'Change project' })).toHaveTextContent(
      'Design & Creation'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Share, currently Not shared' }));
    expect(
      await screen.findByText(
        'Public link is off. Only people with access to Design & Creation (except guests) can view this page, and members with edit access can edit it.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/&amp;/)).not.toBeInTheDocument();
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

  it('ignores stale summary project metadata when project_id no longer matches', () => {
    const { container } = render(
      <Harness
        document={{ ...baseDocument, project_id: 'proj-b' }}
        summaryProjectId="proj-a"
        summaryProjectName="Old Project A"
      />
    );
    const chip = screen.getByRole('button', { name: 'Change project' });
    expect(chip).toHaveTextContent('Change project');
    expect(chip).not.toHaveTextContent('Old Project A');
    expect(container.querySelector('.docs-project-dot')).not.toBeInTheDocument();
  });

  it('binds in-flight share updates to the originating document id after switching pages', async () => {
    let resolveUpdate!: (value: IServerResponse<IDocumentShare>) => void;
    vi.mocked(teamDocumentsApiService.getShare).mockResolvedValue({
      done: true,
      body: { enabled: false, token: null, permission: 'view', expires_at: null },
    });
    vi.mocked(teamDocumentsApiService.updateShare).mockReturnValueOnce(
      new Promise(resolve => {
        resolveUpdate = resolve;
      })
    );
    const onSharedChange = vi.fn();
    const { rerender } = render(
      <Harness document={{ ...baseDocument, id: 'doc-a' }} onSharedChange={onSharedChange} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Share, currently Not shared' }));
    const combobox = await screen.findByRole('combobox', { name: 'General access' });
    fireEvent.mouseDown(combobox);
    fireEvent.click(await screen.findByText('Anyone with the link'));

    // Switch to doc-b before doc-a's update response returns.
    rerender(
      <Harness document={{ ...baseDocument, id: 'doc-b' }} onSharedChange={onSharedChange} />
    );

    await act(async () => {
      resolveUpdate({
        done: true,
        body: { enabled: true, token: 'tok-a', permission: 'view', expires_at: null },
      });
    });

    expect(onSharedChange).toHaveBeenCalledTimes(1);
    expect(onSharedChange).toHaveBeenCalledWith('doc-a', true);
  });

  it('does not open history for another page selected while the save was pending', async () => {
    let finishSave!: (saved: boolean) => void;
    const beforeMove = () =>
      new Promise<boolean>(resolve => {
        finishSave = resolve;
      });
    const { rerender } = render(
      <Harness document={{ ...baseDocument, id: 'doc-a' }} beforeMove={beforeMove} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'history' }));
    rerender(<Harness document={{ ...baseDocument, id: 'doc-b' }} beforeMove={beforeMove} />);
    await act(async () => finishSave(true));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Asking again on the page now open does show it.
    fireEvent.click(screen.getByRole('button', { name: 'history' }));
    await act(async () => finishSave(true));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('closes an open dialog when the editor reloads the page', async () => {
    const { rerender } = render(<Harness document={baseDocument} />);
    fireEvent.click(screen.getByRole('button', { name: 'history' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    rerender(<Harness document={baseDocument} reloadToken={1} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('leaves a newer dialog open when a late history request completes', async () => {
    vi.mocked(teamDocumentsApiService.getShare).mockResolvedValue({
      done: true,
      body: { enabled: false, token: null, permission: 'view', expires_at: null },
    });
    let finishSave!: (saved: boolean) => void;
    const beforeMove = () =>
      new Promise<boolean>(resolve => {
        finishSave = resolve;
      });
    const { rerender } = render(
      <Harness document={{ ...baseDocument, id: 'doc-a' }} beforeMove={beforeMove} />
    );

    // Same page: the move dialog opened while waiting stays.
    fireEvent.click(screen.getByRole('button', { name: 'history' }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect to project' }));
    await act(async () => finishSave(true));
    expect(screen.queryByText('Version history')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Another page: its Share dialog stays too.
    rerender(<Harness document={{ ...baseDocument, id: 'doc-b' }} beforeMove={beforeMove} />);
    fireEvent.click(screen.getByRole('button', { name: 'history' }));
    rerender(<Harness document={{ ...baseDocument, id: 'doc-c' }} beforeMove={beforeMove} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share, currently Not shared' }));
    await act(async () => finishSave(true));
    expect(screen.queryByText('Version history')).not.toBeInTheDocument();
    expect(await screen.findByRole('combobox', { name: 'General access' })).toBeInTheDocument();
  });

  it('keeps a newer dialog when history from before a reload asks to close', async () => {
    const { rerender } = render(<Harness document={baseDocument} />);
    fireEvent.click(screen.getByRole('button', { name: 'history' }));
    await screen.findByText('Version history');
    const staleClose = closeHistory;

    rerender(<Harness document={baseDocument} reloadToken={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect to project' }));
    act(() => staleClose());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
