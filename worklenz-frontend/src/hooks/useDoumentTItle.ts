import { useEffect } from 'react';

// Brand comes from the built index.html <title> (an addon's branding.title can override it).
const brandName =
  (typeof document !== 'undefined' && document.title.split(' | ')[0].trim()) || 'Worklenz';

export const useDocumentTitle = (title: string) => {
  return useEffect(() => {
    document.title = `${brandName} | ${title}`;
  }, [title]);
};
