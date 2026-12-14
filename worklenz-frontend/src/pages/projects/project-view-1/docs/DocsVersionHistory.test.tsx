import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { projectDocumentsApiService } from '@/api/projects/docs/project-documents.api.service';
import { EMPTY_MENTIONS, IProjectDocument } from '@/types/project/project-documents.types';

import { DocsVersionHistory } from './DocsVersionHistory';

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
  const onRestored = vi.fn();
  render(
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
});
