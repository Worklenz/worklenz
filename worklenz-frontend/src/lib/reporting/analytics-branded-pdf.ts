import { jsPDF } from 'jspdf';
import worklenzLogo from '@/assets/images/worklenz-light-mode.png';
import {
  ANALYTICS_PDF_FONT_FAMILY,
  registerAnalyticsPdfFont,
} from '@/lib/reporting/analytics-pdf-fonts';

export interface AnalyticsPdfKpiTile {
  label: string;
  value: string;
  sub?: string;
  tone?: string;
}

export interface AnalyticsBrandedPdfOptions {
  title: string;
  filename: string;
  kpis?: AnalyticsPdfKpiTile[];
  chartPngDataUrl?: string | null;
  /**
   * Optional second chart (e.g. Project Health donut).
   * When set with `chartPngDataUrl`, charts render side-by-side at ~3/4 + ~1/4.
   */
  secondaryChartPngDataUrl?: string | null;
  /** Topic above the primary chart (e.g. "Progress & budget"). */
  chartTitle?: string | null;
  /** Topic above the secondary chart (e.g. "Health status"). */
  secondaryChartTitle?: string | null;
  /** First row = headers, following rows = data (same as the on-screen table). */
  tableRows?: string[][];
  /**
   * Optional hex text colors matching `tableRows` (null = default).
   * Used for tinted numeric/status cells (e.g. variance, utilization, burn).
   */
  tableCellColors?: Array<Array<string | null>> | null;
  /** Organization / team logo URL when available; falls back to Worklenz mark. */
  logoUrl?: string | null;
  /** Compact filter summary shown under the report title. */
  filterDetails?: string | null;
  exportedOn?: string;
  footerNote?: string;
}

const PAGE = {
  marginX: 40,
  marginTop: 28,
  marginBottom: 40,
  width: 841.89, // A4 landscape pt
  height: 595.28,
};

const TONES = {
  primary: '#1890ff',
  border: '#f0f0f0',
  text: '#262626',
  muted: '#8c8c8c',
  footerLine: '#eeeeee',
};

function hexToRgb(hex: string): [number, number, number] {
  const normalized = hex.replace('#', '').trim();
  if (normalized.length !== 6) return [24, 144, 255];
  return [
    parseInt(normalized.slice(0, 2), 16),
    parseInt(normalized.slice(2, 4), 16),
    parseInt(normalized.slice(4, 6), 16),
  ];
}

async function resolveLogoDataUrl(logoUrl?: string | null): Promise<string> {
  const candidates = [logoUrl, worklenzLogo as string].filter(Boolean) as string[];
  for (const candidate of candidates) {
    try {
      const response = await fetch(candidate);
      if (!response.ok) continue;
      const blob = await response.blob();
      if (!blob.type.startsWith('image/')) continue;
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      if (dataUrl.startsWith('data:image/')) return dataUrl;
    } catch {
      // try next candidate
    }
  }
  // Last resort: bundled asset URL (jsPDF can often load same-origin / imported URLs).
  return worklenzLogo as string;
}

const KPI_CARD_FILL: [number, number, number] = [244, 245, 246]; // #f9f9fa

function drawRoundedRect(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  borderRgb: [number, number, number] = [217, 217, 217],
  fillRgb: [number, number, number] = KPI_CARD_FILL
): void {
  // Fill then stroke separately — some jsPDF builds skip fill on 'FD' roundedRect.
  doc.setFillColor(fillRgb[0], fillRgb[1], fillRgb[2]);
  doc.roundedRect(x, y, w, h, r, r, 'F');
  doc.setDrawColor(borderRgb[0], borderRgb[1], borderRgb[2]);
  doc.setLineWidth(1.25);
  doc.roundedRect(x, y, w, h, r, r, 'S');
  doc.setLineWidth(0.5);
}

/** Split "Label: value · Label: value" into parts for bold labels. */
function parseFilterDetailParts(
  details: string
): Array<{ label: string; value: string }> {
  return details
    .split(' · ')
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => {
      const idx = part.indexOf(': ');
      if (idx <= 0) return { label: '', value: part };
      return { label: part.slice(0, idx), value: part.slice(idx + 2) };
    });
}

/**
 * Draw filter summary with bold labels (Time range, Projects, Teams, …)
 * and normal-weight values, wrapping within maxWidth.
 */
function drawFilterDetailsLine(
  doc: jsPDF,
  details: string,
  x: number,
  y: number,
  maxWidth: number
): number {
  const parts = parseFilterDetailParts(details);
  const lineHeight = 10;
  let cursorX = x;
  let cursorY = y;

  const drawSegment = (text: string, bold: boolean) => {
    if (!text) return;
    doc.setFont(ANALYTICS_PDF_FONT_FAMILY, bold ? 'bold' : 'normal');
    // Keep separator / label tokens intact; wrap value words.
    const tokens = bold || text === ' · ' ? [text] : text.split(/(\s+)/);
    for (const token of tokens) {
      if (!token) continue;
      const tokenW = doc.getTextWidth(token);
      if (cursorX > x && cursorX + tokenW > x + maxWidth) {
        cursorX = x;
        cursorY += lineHeight;
      }
      doc.text(token, cursorX, cursorY);
      cursorX += tokenW;
    }
  };

  doc.setFontSize(8);
  doc.setTextColor(89, 89, 89);
  parts.forEach((part, index) => {
    if (index > 0) drawSegment(' · ', false);
    if (part.label) drawSegment(`${part.label}: `, true);
    drawSegment(part.value, false);
  });

  return cursorY + lineHeight;
}

function drawHeader(
  doc: jsPDF,
  title: string,
  logoDataUrl: string,
  filterDetails?: string | null
): number {
  // Match navbar logo: height 26, maxWidth 140 (NavbarLogo.tsx).
  const logoW = 140;
  const logoH = 26;
  try {
    const format = logoDataUrl.includes('image/jpeg') ? 'JPEG' : 'PNG';
    doc.addImage(logoDataUrl, format, PAGE.marginX, PAGE.marginTop, logoW, logoH);
  } catch {
    // Continue without logo if the image cannot be embedded.
  }

  const titleX = PAGE.marginX + logoW + 14;
  const titleMaxW = PAGE.width - titleX - PAGE.marginX;
  doc.setTextColor(38, 38, 38);
  doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'bold');
  doc.setFontSize(14);
  doc.text(title, titleX, PAGE.marginTop + (filterDetails ? 12 : 18), {
    maxWidth: titleMaxW,
  });

  let contentBottom = PAGE.marginTop + Math.max(logoH, filterDetails ? 12 : 18);
  if (filterDetails?.trim()) {
    contentBottom = Math.max(
      contentBottom,
      drawFilterDetailsLine(
        doc,
        filterDetails.trim(),
        titleX,
        PAGE.marginTop + 26,
        titleMaxW
      )
    );
  }

  const dividerY = contentBottom + 10;
  doc.setDrawColor(240, 240, 240);
  doc.line(PAGE.marginX, dividerY, PAGE.width - PAGE.marginX, dividerY);
  return dividerY + 14;
}

function drawKpiCards(
  doc: jsPDF,
  kpis: AnalyticsPdfKpiTile[],
  startY: number
): number {
  if (!kpis.length) return startY;

  let y = startY;
  doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'bold');
  doc.setFontSize(11);
  doc.setTextColor(38, 38, 38);
  doc.text('Summary', PAGE.marginX, y);
  y += 14;

  const tiles = kpis.slice(0, 6);
  const gap = 12;
  const available = PAGE.width - PAGE.marginX * 2;
  const cardW = (available - gap * (tiles.length - 1)) / tiles.length;
  const textMaxW = cardW - 28;
  const lineHeightFactor = doc.getLineHeightFactor();
  const valueLineH = 18 * lineHeightFactor;
  const subLineH = 8 * lineHeightFactor;

  const layouts = tiles.map(kpi => {
    doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'bold');
    doc.setFontSize(18);
    const valueLines = doc.splitTextToSize(String(kpi.value), textMaxW) as string[];
    const extraValueH = Math.max(0, valueLines.length - 1) * valueLineH;

    let subLines: string[] = [];
    let extraSubH = 0;
    if (kpi.sub) {
      doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'normal');
      doc.setFontSize(8);
      subLines = doc.splitTextToSize(kpi.sub, textMaxW) as string[];
      extraSubH = Math.max(0, subLines.length - 1) * subLineH;
    }

    const neededH = Math.ceil(88 + extraValueH + extraSubH);
    return { kpi, valueLines, subLines, extraValueH, neededH };
  });

  const cardH = Math.max(88, ...layouts.map(layout => layout.neededH));

  layouts.forEach(({ kpi, valueLines, subLines, extraValueH }, index) => {
    const x = PAGE.marginX + index * (cardW + gap);
    const tone = kpi.tone || TONES.primary;
    const [tr, tg, tb] = hexToRgb(tone);

    drawRoundedRect(doc, x, y, cardW, cardH, 8, [217, 217, 217], KPI_CARD_FILL);

    doc.setFillColor(tr, tg, tb);
    doc.circle(x + 14, y + 18, 4, 'F');

    doc.setTextColor(89, 89, 89);
    doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'bold');
    doc.setFontSize(12);
    doc.text(kpi.label, x + 24, y + 22, { maxWidth: cardW - 34 });

    doc.setTextColor(tr, tg, tb);
    doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'bold');
    doc.setFontSize(18);
    doc.text(valueLines, x + 14, y + 48);

    if (subLines.length > 0) {
      doc.setTextColor(140, 140, 140);
      doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'normal');
      doc.setFontSize(8);
      doc.text(subLines, x + 14, y + 66 + extraValueH);
    }
  });

  return y + cardH + 16;
}

function drawFooter(
  doc: jsPDF,
  title: string,
  exportedOn: string,
  footerNote?: string
): void {
  const y = PAGE.height - 22;
  const note =
    footerNote?.trim() || `Auto-generated by Worklenz · ${exportedOn} · ${title}`;

  const pageCount = doc.getNumberOfPages();
  for (let page = 1; page <= pageCount; page += 1) {
    doc.setPage(page);
    doc.setDrawColor(238, 238, 238);
    doc.line(PAGE.marginX, y - 10, PAGE.width - PAGE.marginX, y - 10);
    doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(140, 140, 140);
    doc.text(note, PAGE.marginX, y, { maxWidth: PAGE.width - PAGE.marginX * 2 - 80 });
    doc.text(`Page ${page} of ${pageCount}`, PAGE.width - PAGE.marginX, y, {
      align: 'right',
    });
  }
}

/** True for numeric table values (counts, %, currency, "+3 days") — body cells only. */
function isNumericCellValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^[+-]?\d+(\.\d+)?\s+days$/i.test(trimmed)) return true;
  const normalized = trimmed.replace(/[,\s]/g, '');
  return /^-?\$?\(?\d+(\.\d+)?\)?%?$/.test(normalized);
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const cleaned = hex.replace('#', '').trim();
  if (cleaned.length !== 6) return null;
  const r = Number.parseInt(cleaned.slice(0, 2), 16);
  const g = Number.parseInt(cleaned.slice(2, 4), 16);
  const b = Number.parseInt(cleaned.slice(4, 6), 16);
  if ([r, g, b].some(n => Number.isNaN(n))) return null;
  return [r, g, b];
}

/** Measure a table row height from the tallest wrapped cell (jsPDF wrap, not clip). */
function measureTableRowHeight(
  doc: jsPDF,
  cells: string[],
  colW: number,
  options: {
    fontStyle: 'normal' | 'bold';
    fontSize: number;
    lineHeight: number;
    paddingY: number;
    minHeight: number;
  }
): { height: number; linesPerCell: string[][] } {
  doc.setFont(ANALYTICS_PDF_FONT_FAMILY, options.fontStyle);
  doc.setFontSize(options.fontSize);
  const maxTextW = Math.max(8, colW - 8);
  const linesPerCell = cells.map(cell => {
    const text = String(cell ?? '');
    const lines = doc.splitTextToSize(text, maxTextW);
    return Array.isArray(lines) ? lines.map(String) : [String(lines)];
  });
  const maxLines = Math.max(1, ...linesPerCell.map(lines => lines.length));
  const height = Math.max(
    options.minHeight,
    options.paddingY * 2 + maxLines * options.lineHeight
  );
  return { height, linesPerCell };
}

function drawTable(
  doc: jsPDF,
  rows: string[][],
  startY: number,
  cellColors?: Array<Array<string | null>> | null
): void {
  if (!rows.length) return;

  const header = rows[0] || [];
  const body = rows.slice(1);
  const colCount = Math.max(header.length, 1);
  const tableWidth = PAGE.width - PAGE.marginX * 2;
  const colW = tableWidth / colCount;
  const headerLineH = 12;
  const bodyLineH = 10;
  const headerPadY = 7;
  const bodyPadY = 4;
  const minHeaderRowH = 26;
  const minBodyRowH = 18;
  const bottomLimit = PAGE.height - PAGE.marginBottom;
  const borderRgb: [number, number, number] = [140, 140, 140];

  const ensureSpace = (y: number, needed: number): { y: number; newPage: boolean } => {
    if (y + needed <= bottomLimit) return { y, newPage: false };
    doc.addPage();
    return { y: PAGE.marginTop + 12, newPage: true };
  };

  const strokeCellGrid = (atY: number, cols: number, height: number) => {
    doc.setDrawColor(borderRgb[0], borderRgb[1], borderRgb[2]);
    doc.setLineWidth(0.9);
    doc.rect(PAGE.marginX, atY, tableWidth, height, 'S');
    for (let i = 1; i < cols; i += 1) {
      const x = PAGE.marginX + i * colW;
      doc.line(x, atY, x, atY + height);
    }
  };

  let y = ensureSpace(startY, 40).y;
  doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'bold');
  doc.setFontSize(11);
  doc.setTextColor(38, 38, 38);
  doc.text('Table', PAGE.marginX, y);
  y += 8;
  doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'normal');
  doc.setFontSize(8);
  doc.setTextColor(140, 140, 140);
  doc.text(`Report data (${body.length} row${body.length === 1 ? '' : 's'})`, PAGE.marginX, y);
  y += 10;

  const measureHeader = () =>
    measureTableRowHeight(
      doc,
      header.map(cell => String(cell ?? '')),
      colW,
      {
        fontStyle: 'bold',
        fontSize: 11,
        lineHeight: headerLineH,
        paddingY: headerPadY,
        minHeight: minHeaderRowH,
      }
    );

  /** Column header always drawn above data rows (and again after each page break). */
  const drawHeaderRow = (atY: number): number => {
    const { height: headerRowH, linesPerCell } = measureHeader();
    doc.setFillColor(240, 241, 243);
    doc.rect(PAGE.marginX, atY, tableWidth, headerRowH, 'F');
    strokeCellGrid(atY, colCount, headerRowH);
    doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'bold');
    doc.setFontSize(10);
    doc.setTextColor(38, 38, 38);
    header.forEach((_, i) => {
      const lines = linesPerCell[i] || [''];
      lines.forEach((line, lineIndex) => {
        doc.text(line, PAGE.marginX + i * colW + 4, atY + headerPadY + 10 + lineIndex * headerLineH);
      });
    });
    return atY + headerRowH;
  };

  const firstHeaderH = measureHeader().height;
  y = ensureSpace(y, firstHeaderH + 4).y;
  y = drawHeaderRow(y);

  body.forEach((row, rowIndex) => {
    const cells = header.map((_, i) => String(row[i] ?? ''));
    const { height: rowH, linesPerCell } = measureTableRowHeight(doc, cells, colW, {
      fontStyle: 'normal',
      fontSize: 10,
      lineHeight: bodyLineH,
      paddingY: bodyPadY,
      minHeight: minBodyRowH,
    });
    const space = ensureSpace(y, rowH);
    y = space.y;
    if (space.newPage) {
      y = drawHeaderRow(y);
      // Re-check after reprinting the header on the new page.
      const afterHeader = ensureSpace(y, rowH);
      y = afterHeader.y;
      if (afterHeader.newPage) {
        y = drawHeaderRow(y);
      }
    }
    doc.setFillColor(255, 255, 255);
    doc.rect(PAGE.marginX, y, tableWidth, rowH, 'F');
    strokeCellGrid(y, colCount, rowH);
    doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'normal');
    doc.setFontSize(8);
    const rowColors = cellColors?.[rowIndex + 1] || [];
    header.forEach((_, i) => {
      const text = cells[i] ?? '';
      const lines = linesPerCell[i] || [''];
      const rgb = parseHexRgb(rowColors[i] || '') || ([38, 38, 38] as [number, number, number]);
      doc.setTextColor(rgb[0], rgb[1], rgb[2]);
      const numeric = isNumericCellValue(text);
      lines.forEach((line, lineIndex) => {
        const textY = y + bodyPadY + 8 + lineIndex * bodyLineH;
        if (numeric) {
          doc.text(line, PAGE.marginX + (i + 1) * colW - 4, textY, { align: 'right' });
        } else {
          doc.text(line, PAGE.marginX + i * colW + 4, textY);
        }
      });
    });
    y += rowH;
  });
}

/** Prefer the active team's organization logo when present in Redux teams list. */
export function resolveAnalyticsPdfLogoUrl(
  teams: Array<{ id?: string; logo_url?: string | null }> | undefined,
  teamId?: string | null
): string | null {
  if (!teamId || !teams?.length) return null;
  return teams.find(team => team.id === teamId)?.logo_url ?? null;
}

/** Match reporting page chart card: white fill, clearer border, rounded corners. */
const CHART_CARD_BORDER: [number, number, number] = [191, 191, 191]; // #bfbfbf — darker than page border so the card reads clearly in PDF
const CHART_CARD_FILL: [number, number, number] = [255, 255, 255];
const CHART_CARD_PAD = 12;
const CHART_CARD_RADIUS = 8;

/** Place a PNG inside a box without stretching (keeps chart fonts crisp). */
function addContainedImage(
  doc: jsPDF,
  dataUrl: string,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number
): { width: number; height: number } {
  let drawW = boxW;
  let drawH = boxH;
  try {
    const props = doc.getImageProperties(dataUrl);
    const ratio = props.width / Math.max(props.height, 1);
    drawW = boxW;
    drawH = drawW / ratio;
    if (drawH > boxH) {
      drawH = boxH;
      drawW = drawH * ratio;
    }
  } catch {
    // Fall back to the box size if properties cannot be read.
  }
  const x = boxX + (boxW - drawW) / 2;
  const y = boxY + (boxH - drawH) / 2;
  const format = dataUrl.includes('image/jpeg') ? 'JPEG' : 'PNG';
  doc.addImage(dataUrl, format, x, y, drawW, drawH);
  return { width: drawW, height: drawH };
}

const CHART_TOPIC_H = 18;

/** Draw reporting-page-style chart card with optional topic title above the image. */
function drawChartCardWithTopic(
  doc: jsPDF,
  dataUrl: string,
  x: number,
  y: number,
  w: number,
  contentH: number,
  topic?: string | null
): number {
  const hasTopic = !!topic?.trim();
  const cardH = contentH + CHART_CARD_PAD * 2 + (hasTopic ? CHART_TOPIC_H : 0);
  drawRoundedRect(doc, x, y, w, cardH, CHART_CARD_RADIUS, CHART_CARD_BORDER, CHART_CARD_FILL);

  let imageY = y + CHART_CARD_PAD;
  if (hasTopic) {
    doc.setFont(ANALYTICS_PDF_FONT_FAMILY, 'bold');
    doc.setFontSize(11);
    doc.setTextColor(38, 38, 38);
    doc.text(topic!.trim(), x + CHART_CARD_PAD, y + CHART_CARD_PAD + 11, {
      maxWidth: w - CHART_CARD_PAD * 2,
    });
    imageY += CHART_TOPIC_H;
  }

  addContainedImage(
    doc,
    dataUrl,
    x + CHART_CARD_PAD,
    imageY,
    w - CHART_CARD_PAD * 2,
    contentH
  );
  return cardH;
}

/**
 * Build a landscape branded analytics PDF
 * (logo, KPI cards, chart, data table, footer + page numbers).
 */
export async function downloadAnalyticsBrandedPdf(
  options: AnalyticsBrandedPdfOptions
): Promise<void> {
  const exportedOn = options.exportedOn || new Date().toISOString().slice(0, 10);
  const logoDataUrl = await resolveLogoDataUrl(options.logoUrl);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  // Helvetica cannot render CJK / many non-Latin glyphs used in localized reports.
  await registerAnalyticsPdfFont(doc);

  let cursorY = drawHeader(doc, options.title, logoDataUrl, options.filterDetails);
  cursorY = drawKpiCards(doc, options.kpis || [], cursorY);

  const primaryChart = options.chartPngDataUrl;
  const secondaryChart = options.secondaryChartPngDataUrl;
  if (primaryChart && secondaryChart) {
    // Project Health: separate bordered cards for bar (~74%) and donut (~24%).
    const available = PAGE.width - PAGE.marginX * 2;
    const gap = 12;
    const barCardW = available * 0.74;
    const donutCardW = available - barCardW - gap;
    const chartH = Math.min(180, PAGE.height - cursorY - PAGE.marginBottom - 80);
    try {
      const cardH = drawChartCardWithTopic(
        doc,
        primaryChart,
        PAGE.marginX,
        cursorY,
        barCardW,
        chartH,
        options.chartTitle
      );
      drawChartCardWithTopic(
        doc,
        secondaryChart,
        PAGE.marginX + barCardW + gap,
        cursorY,
        donutCardW,
        chartH,
        options.secondaryChartTitle
      );
      cursorY += cardH + 16;
    } catch {
      // Skip charts if embedding fails.
    }
  } else if (primaryChart) {
    const chartW = PAGE.width - PAGE.marginX * 2;
    const chartH = Math.min(200, PAGE.height - cursorY - PAGE.marginBottom - 80);
    try {
      const cardH = drawChartCardWithTopic(
        doc,
        primaryChart,
        PAGE.marginX,
        cursorY,
        chartW,
        chartH,
        options.chartTitle || options.title
      );
      cursorY += cardH + 16;
    } catch {
      // Skip charts if embedding fails.
    }
  }

  if (options.tableRows?.length) {
    // Prefer a fresh page for the table so it is never hidden under the chart.
    if (cursorY > PAGE.height * 0.55) {
      doc.addPage();
      cursorY = drawHeader(doc, options.title, logoDataUrl, options.filterDetails);
    }
    drawTable(doc, options.tableRows, cursorY, options.tableCellColors);
  }

  drawFooter(doc, options.title, exportedOn, options.footerNote);
  doc.save(options.filename);
}
