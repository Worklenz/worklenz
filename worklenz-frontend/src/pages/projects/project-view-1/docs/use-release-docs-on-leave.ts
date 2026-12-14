import { useBlocker } from 'react-router-dom';

import { releaseDocsEditors } from './docs-editor-release';

/**
 * Unmounts the docs editor before the route changes away, however that was started: a link,
 * `navigate()` or the browser's Back button. It never blocks the navigation itself.
 */
export const useReleaseDocsOnLeave = () => {
  useBlocker(({ currentLocation, nextLocation }) => {
    if (currentLocation.pathname !== nextLocation.pathname) releaseDocsEditors();
    return false;
  });
};
