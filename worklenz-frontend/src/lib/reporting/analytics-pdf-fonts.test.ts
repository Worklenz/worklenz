import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { jsPDF } from 'jspdf';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ANALYTICS_PDF_FONT_FAMILY, registerAnalyticsPdfFont } from './analytics-pdf-fonts';

const FONT_DIR = resolve(process.cwd(), 'node_modules/@reductoai/portable-fonts/files');
const MIXED = 'Tokyo office 2026 東京';

describe('analytics PDF fonts', () => {
  const drawn: { text: unknown; face: string }[] = [];
  let doc: jsPDF;

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const file = String(url).split('?')[0].split('/').pop() as string;
      const bytes = readFileSync(resolve(FONT_DIR, file));
      return { ok: true, arrayBuffer: async () => new Uint8Array(bytes).buffer };
    });
    doc = new jsPDF({ unit: 'pt' });
    const draw = doc.text.bind(doc);
    doc.text = ((text: string, ...rest: [number, number]) => {
      drawn.push({ text, face: doc.getFont().fontName });
      return draw(text, ...rest);
    }) as typeof doc.text;
    await registerAnalyticsPdfFont(doc);
    doc.setFontSize(8);
  });

  it('draws the Latin and CJK parts of one string with different faces', () => {
    drawn.length = 0;
    doc.text(MIXED, 10, 10);

    expect(drawn).toEqual([
      { text: 'Tokyo office 2026 ', face: ANALYTICS_PDF_FONT_FAMILY },
      { text: '東京', face: 'WorklenzPdfFallback' },
    ]);
  });

  it('wraps mixed text into lines no wider than the limit', () => {
    const text = `${'Ǆ'.repeat(30)} 中文 ${MIXED} ${'東京'.repeat(20)}`;
    const lines: string[] = doc.splitTextToSize(text, 140);

    lines.forEach(line => expect(doc.getTextWidth(line)).toBeLessThanOrEqual(140));
    expect(lines.join('').replace(/ /g, '')).toBe(text.replace(/ /g, ''));
  });
});
