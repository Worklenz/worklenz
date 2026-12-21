import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { projectDocumentsApiService } from '@/api/projects/docs/project-documents.api.service';
import { EMPTY_MENTIONS, IProjectDocument } from '@/types/project/project-documents.types';

import { DocsVersionHistory } from './DocsVersionHistory';
import { mentionStore } from './mention-store';

vi.mock('react-i18next', () => {
  const t = (_key: string, options?: { defaultValue: string }) => options?.defaultValue;
  return { useTranslation: () => ({ t }) };
});
vi.mock('@/api/projects/docs/project-documents.api.service', () => ({
  projectDocumentsApiService: { versions: vi.fn(), version: vi.fn(), restoreVersion: vi.fn() },
}));
vi.mock('./DocsDocumentEditor', () => ({ DocsDocumentEditor: () => <div>preview body</div> }));

afterEach(cleanup);

const entry = (id: string, name: string) => ({
  id,
  title: `Title ${id}`,
  edited_by_name: name,
  is_public_edit: false,
  restored_from: null,
  updated_at: '2026-01-02T10:00:00.000Z',
});

it('lists who saved each version and restores an earlier one', async () => {
  const api = vi.mocked(projectDocumentsApiService);
  api.versions.mockResolvedValue({
    done: true,
    body: [entry('new', 'Ana'), entry('old', 'Ben')],
  } as never);
  api.version.mockImplementation(
    async (_document, id) =>
      ({
        done: true,
        body: {
          ...entry(id, 'x'),
          content: { version: 1, sections: [] },
          mentions: EMPTY_MENTIONS,
        },
      }) as never
  );
  api.restoreVersion.mockResolvedValue({ done: true, body: { id: 'page' } } as never);
  const restoredMentions = { members: {}, tasks: {} };
  const onRestored = vi.fn(() => mentionStore.set(restoredMentions));
  const { unmount } = render(
    <DocsVersionHistory
      document={{ id: 'page', updated_at: 'stamp' } as IProjectDocument}
      onClose={vi.fn()}
      onRestored={onRestored}
    />
  );

  expect(await screen.findByText('Title new')).toBeInTheDocument();
  const restore = screen.getByRole('button', { name: 'Restore this version' });
  expect(restore).toBeDisabled();
  fireEvent.click(screen.getByText('Ben'));
  expect(await screen.findByText('Title old')).toBeInTheDocument();
  fireEvent.click(restore);
  await waitFor(() => expect(onRestored).toHaveBeenCalledWith({ id: 'page' }));
  expect(api.restoreVersion).toHaveBeenCalledWith('page', 'old', 'stamp');
  // Closing must not put the pre-restore names back.
  unmount();
  expect(mentionStore.get()).toBe(restoredMentions);
});

it('shows only the error when the history cannot be loaded', async () => {
  vi.mocked(projectDocumentsApiService.versions).mockRejectedValue(new Error('offline'));
  render(
    <DocsVersionHistory
      document={{ id: 'page', updated_at: 'stamp' } as IProjectDocument}
      onClose={vi.fn()}
      onRestored={vi.fn()}
    />
  );
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('list')).not.toBeInTheDocument();
});

it('cannot be dismissed while a restore is pending, and can again if it fails', async () => {
  const api = vi.mocked(projectDocumentsApiService);
  api.versions.mockResolvedValue({ done: true, body: [entry('new', 'Ana'), entry('old', 'Ben')] } as never);
  api.version.mockResolvedValue({
    done: true,
    body: { ...entry('old', 'Ben'), content: { version: 1, sections: [] }, mentions: EMPTY_MENTIONS },
  } as never);
  let fail: (error: Error) => void = () => undefined;
  api.restoreVersion.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)) as never);
  const onClose = vi.fn();
  render(
    <DocsVersionHistory
      document={{ id: 'page', updated_at: 'stamp' } as IProjectDocument}
      onClose={onClose}
      onRestored={vi.fn()}
    />
  );
  fireEvent.click(await screen.findByText('Ben'));
  const restore = screen.getByRole('button', { name: 'Restore this version' });
  await waitFor(() => expect(restore).toBeEnabled());
  fireEvent.click(restore);

  const close = screen.getByText('Close').closest('button')!;
  expect(close).toBeDisabled();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', keyCode: 27 });
  expect(onClose).not.toHaveBeenCalled();

  fail(new Error('offline'));
  await waitFor(() => expect(close).toBeEnabled());
  fireEvent.click(close);
  expect(onClose).toHaveBeenCalled();
});

it('restores against the page as first opened and keeps names refreshed meanwhile', async () => {
  const api = vi.mocked(projectDocumentsApiService);
  api.versions.mockResolvedValue({ done: true, body: [entry('new', 'Ana'), entry('old', 'Ben')] } as never);
  api.version.mockResolvedValue({
    done: true,
    body: { ...entry('old', 'Ben'), content: { version: 1, sections: [] }, mentions: EMPTY_MENTIONS },
  } as never);
  api.restoreVersion.mockResolvedValue({ done: false } as never);
  const props = { onClose: vi.fn(), onRestored: vi.fn() };
  const { rerender, unmount } = render(
    <DocsVersionHistory {...props} document={{ id: 'page', updated_at: 'opened' } as IProjectDocument} />
  );
  fireEvent.click(await screen.findByText('Ben'));
  await screen.findByText('Title old');

  const refreshed = { members: {}, tasks: {} };
  mentionStore.set(refreshed);
  rerender(
    <DocsVersionHistory {...props} document={{ id: 'page', updated_at: 'newer' } as IProjectDocument} />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }));
  await waitFor(() => expect(api.restoreVersion).toHaveBeenLastCalledWith('page', 'old', 'opened'));
  unmount();
  expect(mentionStore.get()).toBe(refreshed);
});
