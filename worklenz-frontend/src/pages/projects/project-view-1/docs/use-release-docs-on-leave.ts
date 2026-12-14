import { useBlocker } from 'react-router-dom';

import { releaseDocsEditors } from './docs-editor-release';

// `/docs/` and `/docs` are the same page.
const trimSlashes = (pathname: string) => pathname.replace(/\/+$/, '');

/**
 * Unmounts the docs editor before the route changes away, however that was started: a link,
 * `navigate()` or the browser's Back button. It never blocks the navigation itself.
 */
export const useReleaseDocsOnLeave = () => {
  useBlocker(({ currentLocation, nextLocation }) => {
    if (trimSlashes(currentLocation.pathname) !== trimSlashes(nextLocation.pathname)) {
      releaseDocsEditors();
    }
    return false;
  });
};
