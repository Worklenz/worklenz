import { MouseEvent } from 'react';

import { releaseDocsEditors } from '@/pages/projects/project-view-1/docs/docs-editor-release';

const DOCS_PATH = '/worklenz/docs';

/**
 * Unmounts the docs editor when a navbar link is about to leave Docs. Attach as a capture
 * handler, so it runs before the router navigates. It also sees the navbar's dropdowns.
 */
export const releaseDocsOnLeave = (event: MouseEvent) => {
  if (window.location.pathname !== DOCS_PATH) return;
  // These open elsewhere, so this page and its editor stay.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;
  const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
  if (!link || link.target === '_blank' || link.origin !== window.location.origin) return;
  if (link.pathname !== DOCS_PATH) releaseDocsEditors();
};
