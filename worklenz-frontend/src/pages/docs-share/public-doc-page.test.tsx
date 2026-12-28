import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { publicDocumentsApiService } from '@/api/projects/docs/public-documents.api.service';
import { EMPTY_MENTIONS, IPublicDocument } from '@/types/project/project-documents.types';

import PublicDocPage from './public-doc-page';

const theme = vi.hoisted(() => ({ toggle: vi.fn() }));
vi.mock('@/features/theme/themeSlice', () => ({ toggleThemeWithTransition: theme.toggle }));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => vi.fn() }));
vi.mock('@/hooks/useAppSelector', () => ({ useAppSelector: () => 'light' }));

vi.mock('react-i18next', () => {
  const t = (_key: string, options: { defaultValue: string }) => options.defaultValue;
  return { useTranslation: () => ({ t }) };
});
vi.mock('react-router-dom', () => ({ useParams: () => ({ token: 'share-token' }) }));
vi.mock('@/api/projects/docs/public-documents.api.service', () => ({
  publicDocumentsApiService: { get: vi.fn(), update: vi.fn() },
}));
vi.mock('@/pages/projects/project-view-1/docs/DocsEditor', () => ({
  default: ({
    title,
    readOnly,
    saveState,
    onTitleChange,
  }: {
    title: string;
    readOnly: boolean;
    saveState: string;
    onTitleChange: (value: string) => void;
  }) => (
    <>
      <input aria-label="Page title" readOnly={readOnly} value={title} onChange={event => onTitleChange(event.target.value)} />
      <span data-testid="save-state">{saveState}</span>
    </>
  ),
}));

const shared = (permission: 'view' | 'edit'): IPublicDocument => ({
  title: 'Launch plan',
  content: { version: 1, sections: [] },
  permission,
  updated_at: '2026-01-01T00:00:00.000Z',
  mentions: EMPTY_MENTIONS,
});

const flushPromises = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('says a revoked or unknown link is unavailable', async () => {
  vi.mocked(publicDocumentsApiService.get).mockResolvedValue({ status: 'unavailable' });
  render(<PublicDocPage />);
  await flushPromises();
  expect(screen.getByText('This link is not available')).toBeTruthy();
});

it('opens a view link read only', async () => {
  vi.mocked(publicDocumentsApiService.get).mockResolvedValue({ status: 'ok', document: shared('view') });
  render(<PublicDocPage />);
  await flushPromises();
  expect(screen.getByLabelText('Page title')).toHaveAttribute('readonly');
  expect(screen.getByText('Shared document. View only.')).toBeTruthy();
});

it('autosaves through an edit link', async () => {
  vi.mocked(publicDocumentsApiService.get).mockResolvedValue({ status: 'ok', document: shared('edit') });
  vi.mocked(publicDocumentsApiService.update).mockResolvedValue({ status: 'ok', document: shared('edit') });
  render(<PublicDocPage />);
  await flushPromises();
  fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Launch plan v2' } });
  await act(async () => { await vi.advanceTimersByTimeAsync(900); });
  expect(publicDocumentsApiService.update).toHaveBeenCalledWith(
    'share-token',
    expect.objectContaining({ title: 'Launch plan v2', expected_updated_at: '2026-01-01T00:00:00.000Z' })
  );
  expect(screen.getByTestId('save-state').textContent).toBe('saved');
});

it('keeps unsaved text and stops saving when the link loses edit access', async () => {
  vi.mocked(publicDocumentsApiService.get).mockResolvedValue({ status: 'ok', document: shared('edit') });
  vi.mocked(publicDocumentsApiService.update).mockResolvedValue({ status: 'unavailable' });
  render(<PublicDocPage />);
  await flushPromises();
  fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'My draft' } });
  await act(async () => { await vi.advanceTimersByTimeAsync(900); });
  expect(screen.getByLabelText('Page title')).toHaveValue('My draft');
  expect(screen.getByText(/no longer allows editing/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'More' } });
  await act(async () => { await vi.advanceTimersByTimeAsync(900); });
  expect(publicDocumentsApiService.update).toHaveBeenCalledTimes(1);
});

it('lets a visitor switch between light and dark mode', async () => {
  vi.mocked(publicDocumentsApiService.get).mockResolvedValue({ status: 'ok', document: shared('view') });
  render(<PublicDocPage />);
  await flushPromises();
  fireEvent.click(screen.getByRole('button', { name: 'Switch to dark mode' }));
  expect(theme.toggle).toHaveBeenCalledTimes(1);
});
