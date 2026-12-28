import { act, cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

import { useReleaseDocsOnLeave } from './use-release-docs-on-leave';

const release = vi.hoisted(() => vi.fn());
vi.mock('./docs-editor-release', () => ({ releaseDocsEditors: release }));

afterEach(() => {
  cleanup();
  release.mockReset();
});

const Docs = () => {
  useReleaseDocsOnLeave();
  return <div>docs</div>;
};

const renderDocs = () => {
  const router = createMemoryRouter(
    [
      { path: '/docs', element: <Docs /> },
      { path: '/home', element: <div>home</div> },
    ],
    { initialEntries: ['/home', '/docs'], initialIndex: 1 }
  );
  render(<RouterProvider router={router} />);
  return router;
};

it('keeps the editor when only the query changes', async () => {
  const router = renderDocs();
  await act(() => router.navigate('/docs?doc=2'));
  expect(release).not.toHaveBeenCalled();
});

it.each([
  ['a navigation', '/home'],
  ['the Back button', -1],
])('releases the editor on %s away, without blocking it', async (_case, to) => {
  const router = renderDocs();
  await act(async () => {
    await router.navigate(to as string);
  });
  expect(release).toHaveBeenCalled();
  expect(await screen.findByText('home')).toBeInTheDocument();
});

it('treats a trailing slash or different case as the same page', async () => {
  const router = renderDocs();
  await act(() => router.navigate('/docs/?doc=2'));
  await act(() => router.navigate('/docs'));
  await act(() => router.navigate('/Docs'));
  expect(release).not.toHaveBeenCalled();
});
