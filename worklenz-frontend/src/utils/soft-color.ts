import type { CSSProperties } from 'react';

/** Colors for a quiet chip: a light tint behind text in the same hue. */
export interface SoftColor {
  background: string;
  color: string;
  /** The saved color, unchanged, for dots and flags. */
  solid: string;
}

type Rgb = [number, number, number];

const FALLBACK = '#6c7382';
const MIN_TEXT_CONTRAST = 4.5;
const SURFACE: Record<'light' | 'dark', Rgb> = { light: [255, 255, 255], dark: [25, 27, 33] };
const TINT = { light: 0.14, dark: 0.2 };
const INK: Record<'light' | 'dark', Rgb> = { light: [20, 22, 30], dark: [255, 255, 255] };

const parse = (hex: string): Rgb | null => {
  let value = hex.trim().replace(/^#/, '');
  if (value.length === 3) value = [...value].map(c => c + c).join('');
  // Saved status colors can carry a 2 character alpha suffix.
  value = value.slice(0, 6);
  if (!/^[0-9a-f]{6}$/i.test(value)) return null;
  return [0, 2, 4].map(i => parseInt(value.slice(i, i + 2), 16)) as Rgb;
};

const mix = (from: Rgb, to: Rgb, amount: number): Rgb =>
  from.map((channel, i) => Math.round(channel + (to[i] - channel) * amount)) as Rgb;

const toHex = (rgb: Rgb) => `#${rgb.map(c => c.toString(16).padStart(2, '0')).join('')}`;

const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map(c => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const cache = new Map<string, SoftColor>();

/**
 * Turns a saved color into a readable tint pair. The text starts at the saved
 * hue and moves toward ink only as far as WCAG AA (4.5:1) needs.
 */
export const getSoftColor = (hex: string | null | undefined, isDark = false): SoftColor => {
  const key = `${hex}|${isDark}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const mode = isDark ? 'dark' : 'light';
  const base = parse(hex || FALLBACK) ?? (parse(FALLBACK) as Rgb);
  const background = mix(SURFACE[mode], base, TINT[mode]);
  let step = 0;
  let text = base;
  while (contrast(text, background) < MIN_TEXT_CONTRAST && step < 1) {
    step += 0.05;
    text = mix(base, INK[mode], Math.min(step, 1));
  }

  const result = { background: toHex(background), color: toHex(text), solid: toHex(base) };
  cache.set(key, result);
  return result;
};

/** Pair with `softColorVars`. The stylesheet picks the light or dark values. */
export const SOFT_COLOR_CLASS = 'wl-soft';

/** CSS variables for one saved color, covering both themes at once. */
export const softColorVars = (hex: string | null | undefined): CSSProperties => {
  const light = getSoftColor(hex, false);
  const dark = getSoftColor(hex, true);
  return {
    '--soft-bg': light.background,
    '--soft-ink': light.color,
    '--soft-bg-dark': dark.background,
    '--soft-ink-dark': dark.color,
    '--soft-solid': light.solid,
  } as CSSProperties;
};
