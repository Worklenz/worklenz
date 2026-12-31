import { decodeHtmlEntities, escapeHtmlEntities, getHtmlTextSearchVariants } from "../shared/html-entity-utils";

/** The app stores names and comments HTML-escaped ("R&amp;D"). API clients get the real text. */
export const plainText = <T extends string | null | undefined>(value: T): T extends string ? string : string | null =>
  (value === null || value === undefined ? null : decodeHtmlEntities(value)) as T extends string ? string : string | null;

/**
 * Plain text in the escaped form the app stores. Unlike sanitizePlainText this keeps everything:
 * "Fix <Button> & <Input>" is text here, not markup, and is just as safe once escaped.
 */
export const toStoredText = (value: string): string => escapeHtmlEntities(value.trim());

/** ILIKE patterns that find a term however it was stored, with % and _ matched literally. */
export const searchPatterns = (term: string): string[] =>
  getHtmlTextSearchVariants(term).map((variant) => `%${variant.replace(/[\\%_]/g, "\\$&")}%`);

/** Descriptions are HTML. Keep the line breaks of plain text sent by tools such as Zapier. */
export const descriptionToHtml = (value: string): string =>
  /<[a-z][^>]*>/i.test(value) ? value : value.replace(/\r?\n/g, "<br />");
