import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { releaseDocsOnLeave } from './release-docs-on-leave';

const release = vi.hoisted(() => vi.fn());
vi.mock('@/pages/projects/project-view-1/docs/docs-editor-release', () => ({
  releaseDocsEditors: release,
}));

beforeEach(() => window.history.pushState({}, '', '/worklenz/docs'));
afterEach(() => {
  cleanup();
  release.mockReset();
});

const click = (href: string, init?: object, target?: string) => {
  render(
    <div onClickCapture={releaseDocsOnLeave}>
      <a href={href} target={target} onClick={event => event.preventDefault()}>
        <span>link</span>
      </a>
    </div>
  );
  fireEvent.click(screen.getByText('link'), init);
};

it('releases the editor when a link leaves Docs', () => {
  click('/worklenz/projects');
  expect(release).toHaveBeenCalledTimes(1);
});

it.each([
  ['stays on Docs', '/worklenz/docs?doc=1', undefined, undefined],
  ['opens a new tab by modifier', '/worklenz/home', { ctrlKey: true }, undefined],
  ['opens a new tab by target', '/worklenz/home', undefined, '_blank'],
  ['leaves the app', 'https://example.com/help', undefined, undefined],
])('keeps the editor when the link %s', (_case, href, init, target) => {
  click(href, init, target);
  expect(release).not.toHaveBeenCalled();
});
