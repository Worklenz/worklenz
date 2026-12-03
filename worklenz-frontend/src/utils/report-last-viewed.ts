/**
 * When this viewer last saw a report with the same filters, so the next request
 * can ask how many time entries changed since. A per-browser convenience: it
 * works without storage, the report just shows no change notice.
 */
const STORAGE_KEY = 'reportLastViewed';
const MAX_ENTRIES = 30;

const read = (): [string, string][] => {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
};

export const getLastViewed = (filters: string): string | undefined =>
  read().find(([key]) => key === filters)?.[1];

export const setLastViewed = (filters: string, viewedAt: string): void => {
  const others = read().filter(([key]) => key !== filters);
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([[filters, viewedAt], ...others].slice(0, MAX_ENTRIES))
    );
  } catch {
    // Storage is full or blocked.
  }
};
