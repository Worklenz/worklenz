import { describe, expect, it } from 'vitest';
import { getSoftColor } from './soft-color';

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('getSoftColor', () => {
  const saved = ['#a9a9a9', '#70a6f3', '#fbc84c', '#75c997', '#f37070', '#154c9b', '#000', '#ffffff'];

  it.each(saved.flatMap(c => [[c, false] as const, [c, true] as const]))(
    'keeps text readable for %s (dark: %s)',
    (color, isDark) => {
      const soft = getSoftColor(color, isDark);
      expect(contrast(soft.color, soft.background)).toBeGreaterThanOrEqual(4.5);
    }
  );

  it('keeps the saved color for dots and ignores an alpha suffix', () => {
    expect(getSoftColor('#70A6F369').solid).toBe('#70a6f3');
  });

  it('falls back to neutral gray for missing or invalid colors', () => {
    expect(getSoftColor(undefined).solid).toBe('#6c7382');
    expect(getSoftColor('tomato').solid).toBe('#6c7382');
  });
});
