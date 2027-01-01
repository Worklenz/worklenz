/**
 * Worklenz design tokens.
 *
 * Single source of truth for the interface palette. `theme.config.ts` feeds
 * these into Ant Design, `tailwind.config.js` mirrors the brand and gray
 * scales, and `styles/design-system.css` exposes them as `--wl-*` variables.
 *
 * Colors users pick and save (status, label, project, phase) are data, not
 * interface colors, and live in `shared/constants.ts`.
 */
export const brand = {
  25: '#f3f8ff',
  50: '#ebf3ff',
  100: '#dceaff',
  200: '#c2daff',
  300: '#98c0fd',
  400: '#629cf6',
  500: '#3a7eee',
  600: '#1f65e0',
  700: '#1a51b8',
  800: '#1a438f',
  900: '#1a3870',
} as const;

export const semantic = {
  success: '#2b9a66',
  warning: '#e09a17',
  error: '#d93a3f',
  orange: '#e97a1f',
  purple: '#7a4fd6',
  cyan: '#12a0a8',
  magenta: '#d8468f',
  geekblue: '#3451c6',
} as const;

/** Lighter status colors for dark surfaces, where the base ones read too dim. */
export const semanticDark = {
  success: '#3dae78',
  warning: '#e5a833',
  error: '#ee6a6f',
} as const;

export interface SurfaceTokens {
  primary: string;
  primaryHover: string;
  primaryActive: string;
  primaryBg: string;
  primaryBgHover: string;
  primaryBorder: string;
  primaryText: string;
  canvas: string;
  surface: string;
  raised: string;
  subtle: string;
  border: string;
  borderStrong: string;
  text: string;
  textSecondary: string;
  textTertiary: string;
  textDisabled: string;
  hover: string;
  active: string;
  shadowSm: string;
  shadowMd: string;
  shadowLg: string;
}

export const surfaces: Record<'light' | 'dark', SurfaceTokens> = {
  light: {
    primary: brand[600],
    primaryHover: '#3274ea',
    primaryActive: brand[700],
    primaryBg: brand[50],
    primaryBgHover: brand[100],
    primaryBorder: brand[200],
    primaryText: brand[700],
    canvas: '#f5f6f8',
    surface: '#ffffff',
    raised: '#ffffff',
    subtle: '#f9fafb',
    border: '#d9dce3',
    borderStrong: '#b5bac5',
    text: '#1e2027',
    textSecondary: '#555b69',
    textTertiary: '#6b7281',
    textDisabled: '#a8aebb',
    hover: 'rgba(30, 36, 54, 0.05)',
    active: 'rgba(30, 36, 54, 0.08)',
    shadowSm: '0 1px 2px rgba(23, 28, 44, 0.06)',
    shadowMd: '0 1px 2px rgba(23, 28, 44, 0.05), 0 6px 16px -4px rgba(23, 28, 44, 0.1)',
    shadowLg:
      '0 0 0 1px rgba(23, 28, 44, 0.05), 0 4px 10px -2px rgba(23, 28, 44, 0.08), 0 18px 40px -12px rgba(23, 28, 44, 0.2)',
  },
  dark: {
    primary: '#3f80f0',
    primaryHover: '#5a93f5',
    primaryActive: '#2b66d6',
    primaryBg: '#162a4d',
    primaryBgHover: '#1c3562',
    primaryBorder: '#27498a',
    primaryText: '#8fbaff',
    canvas: '#111318',
    surface: '#191b21',
    raised: '#20232a',
    subtle: '#15171c',
    border: '#3b3f4b',
    borderStrong: '#555b69',
    text: '#e8eaee',
    textSecondary: '#a7adba',
    textTertiary: '#7f8695',
    textDisabled: '#5d6371',
    hover: 'rgba(226, 232, 255, 0.06)',
    active: 'rgba(226, 232, 255, 0.1)',
    shadowSm: '0 1px 2px rgba(0, 0, 0, 0.3)',
    shadowMd: '0 1px 2px rgba(0, 0, 0, 0.3), 0 8px 20px -4px rgba(0, 0, 0, 0.45)',
    shadowLg: '0 0 0 1px rgba(226, 232, 255, 0.08), 0 20px 48px -12px rgba(0, 0, 0, 0.7)',
  },
};

/** Hairline dividers sit between canvas and the control border. */
export const hairline = { light: '#e6e8ec', dark: '#2b2e38' } as const;

export const fontFamily =
  "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans', sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji'";

export const radius = { xs: 4, sm: 6, md: 8, lg: 12 } as const;
