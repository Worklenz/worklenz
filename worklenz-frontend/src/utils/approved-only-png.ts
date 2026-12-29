const BAND_HEIGHT = 32;

/** The export's file name, marked when its figures are approved time only. */
export const approvedOnlyFileName = (fileName: string, label: string | null): string =>
  label ? fileName.replace(/\.png$/, '-Approved-time-only.png') : fileName;

/** The chart with the label drawn above it. Without a label the canvas is returned as it was. */
export const withApprovedOnlyLabel = (
  chart: HTMLCanvasElement,
  label: string | null,
  background: string,
  textColor: string
): HTMLCanvasElement => {
  if (!label) return chart;
  const canvas = document.createElement('canvas');
  canvas.width = chart.width;
  canvas.height = chart.height + BAND_HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) return chart;
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = textColor;
  context.font = '600 14px sans-serif';
  context.textBaseline = 'middle';
  context.fillText(label, 16, BAND_HEIGHT / 2);
  context.drawImage(chart, 0, BAND_HEIGHT);
  return canvas;
};
