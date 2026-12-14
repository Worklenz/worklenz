import { decodeHtmlEntities } from '@/utils/html-entities';

/**
 * Decode HTML entities stored by backend sanitizePlainText() for display
 * in analytics charts, tables, and filter labels.
 *
 * Do not use on values already decoded by the reporting-analytics APIs
 * (series project/client/milestone/member names) — decode once only.
 */
export const analyticsDisplayText = (text: string | null | undefined): string =>
  decodeHtmlEntities(text ?? '');

/**
 * Truncate a display label. Expects already-display-ready text (decoded if needed).
 * Does not decode, so truncating backend-decoded series labels is safe.
 */
export const shortAnalyticsLabel = (name: string, max = 14): string => {
  if (name.length <= max) return name;
  return `${name.slice(0, max - 1)}…`;
};
