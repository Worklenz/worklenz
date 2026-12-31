import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { projectsApiService } from '@/api/projects/projects.api.service';

import { DocsMoveModal } from './DocsMoveModal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string }) => options.defaultValue,
  }),
}));

vi.mock('@/api/projects/projects.api.service', () => ({
  projectsApiService: { getProjects: vi.fn() },
}));

vi.mock('@/api/projects/docs/team-documents.api.service', () => ({
  teamDocumentsApiService: { move: vi.fn() },
}));

beforeEach(() => {
  vi.mocked(projectsApiService.getProjects).mockResolvedValue({
    done: true,
    body: {
      total: 1,
      data: [{ id: 'project-1', name: 'Design &amp; Creation' }],
    },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('decodes project names in the project picker', async () => {
  render(
    <DocsMoveModal
      documentId="doc-1"
      projectId={null}
      subpageCount={0}
      open
      onClose={vi.fn()}
      beforeMove={async () => true}
      onMoved={vi.fn()}
    />
  );

  const picker = await screen.findByRole('combobox', { name: 'Project' });
  fireEvent.mouseDown(picker);
  expect(await screen.findByText('Design & Creation')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText(/&amp;/)).not.toBeInTheDocument());
});
