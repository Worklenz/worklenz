import type { jsPDF } from 'jspdf';
import liberationSansRegularUrl from '@reductoai/portable-fonts/files/LiberationSans-Regular.ttf?url';
import liberationSansBoldUrl from '@reductoai/portable-fonts/files/LiberationSans-Bold.ttf?url';
import droidSansFallbackUrl from '@reductoai/portable-fonts/files/DroidSansFallback.ttf?url';

/**
 * Primary face for analytics branded PDF text (Latin, digits, punctuation, with
 * real regular + bold weights).
 */
export const ANALYTICS_PDF_FONT_FAMILY = 'WorklenzPdfSans';

/**
 * Fallback face for CJK / other non-Latin text. DroidSansFallback has NO Latin
 * letters or digits in its cmap, so it must never be used as the primary face
 * (text would render blank), only for strings that need its glyphs.
 */
const FALLBACK_FONT_FAMILY = 'WorklenzPdfFallback';

const FONT_SOURCES = {
  regular: { file: 'LiberationSans-Regular.ttf', url: liberationSansRegularUrl },
  bold: { file: 'LiberationSans-Bold.ttf', url: liberationSansBoldUrl },
  fallback: { file: 'DroidSansFallback.ttf', url: droidSansFallbackUrl },
} as const;

type FontKey = keyof typeof FONT_SOURCES;

const fontBase64Cache = new Map<FontKey, Promise<string>>();

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function loadFontBase64(key: FontKey): Promise<string> {
  let promise = fontBase64Cache.get(key);
  if (!promise) {
    promise = (async () => {
      const response = await fetch(FONT_SOURCES[key].url);
      if (!response.ok) {
        throw new Error(`Failed to load PDF font ${FONT_SOURCES[key].file} (${response.status})`);
      }
      return arrayBufferToBase64(await response.arrayBuffer());
    })().catch(error => {
      fontBase64Cache.delete(key);
      throw error;
    });
    fontBase64Cache.set(key, promise);
  }
  return promise;
}

/** Characters Liberation Sans covers: Latin, Latin Extended, Greek, Cyrillic, punctuation, currency. */
// eslint-disable-next-line no-control-regex
const NEEDS_FALLBACK = /[^\u0000-\u052F\u1E00-\u1FFF\u2000-\u20CF\u2100-\u21FF\u2200-\u22FF\u25A0-\u25FF]/;

function needsFallback(text: unknown): boolean {
  if (Array.isArray(text)) return text.some(needsFallback);
  return typeof text === 'string' && NEEDS_FALLBACK.test(text);
}

/**
 * Register fonts on the jsPDF instance and make text calls pick the right face
 * per string: Liberation Sans normally, DroidSansFallback when the string
 * contains glyphs Liberation lacks (CJK etc.).
 */
export async function registerAnalyticsPdfFont(doc: jsPDF): Promise<string> {
  const [regular, bold, fallback] = await Promise.all([
    loadFontBase64('regular'),
    loadFontBase64('bold'),
    loadFontBase64('fallback'),
  ]);

  doc.addFileToVFS(FONT_SOURCES.regular.file, regular);
  doc.addFont(FONT_SOURCES.regular.file, ANALYTICS_PDF_FONT_FAMILY, 'normal');
  doc.addFileToVFS(FONT_SOURCES.bold.file, bold);
  doc.addFont(FONT_SOURCES.bold.file, ANALYTICS_PDF_FONT_FAMILY, 'bold');
  doc.addFileToVFS(FONT_SOURCES.fallback.file, fallback);
  doc.addFont(FONT_SOURCES.fallback.file, FALLBACK_FONT_FAMILY, 'normal');
  doc.addFont(FONT_SOURCES.fallback.file, FALLBACK_FONT_FAMILY, 'bold');
  doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'normal');

  // Run `fn` with the fallback face active when `text` needs it, then restore.
  const withFace = <T>(text: unknown, fn: () => T): T => {
    if (!needsFallback(text)) return fn();
    const current = doc.getFont();
    doc.setFont(FALLBACK_FONT_FAMILY, current.fontStyle === 'bold' ? 'bold' : 'normal');
    try {
      return fn();
    } finally {
      doc.setFont(current.fontName, current.fontStyle);
    }
  };

  const originalText = doc.text.bind(doc);
  const originalWidth = doc.getTextWidth.bind(doc);
  const originalSplit = doc.splitTextToSize.bind(doc);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (doc as any).text = (text: unknown, ...rest: unknown[]) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    withFace(text, () => (originalText as any)(text, ...rest));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (doc as any).getTextWidth = (text: string) => withFace(text, () => originalWidth(text));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (doc as any).splitTextToSize = (text: string, maxlen: number, options?: any) =>
    withFace(text, () => originalSplit(text, maxlen, options));

  return ANALYTICS_PDF_FONT_FAMILY;
}
