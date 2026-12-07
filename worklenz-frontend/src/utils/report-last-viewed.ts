import { getUserSession } from '@/utils/session-helper';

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

/** The same filters in another team, or for another viewer, are a different report. */
const scoped = (filters: string): string => {
  const session = getUserSession();
  return `${session?.team_id ?? ''}:${session?.id ?? ''}:${filters}`;
};

export const getLastViewed = (filters: string): string | undefined => {
  const wanted = scoped(filters);
  return read().find(([key]) => key === wanted)?.[1];
};

export const setLastViewed = (filters: string, viewedAt: string): void => {
  const wanted = scoped(filters);
  const others = read().filter(([key]) => key !== wanted);
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([[wanted, viewedAt], ...others].slice(0, MAX_ENTRIES))
    );
  } catch {
    // Storage is full or blocked.
  }
};
