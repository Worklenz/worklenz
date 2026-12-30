import type { CSSProperties } from 'react';
import { theme } from '@/shared/antd-imports';

/** The theme tokens week-grid.css paints with, as CSS variables for the grid's root element. */
export const useWeekGridVars = (): CSSProperties => {
  const { token } = theme.useToken();
  return {
    '--wg-bg': token.colorBgContainer,
    '--wg-text': token.colorText,
    '--wg-muted': token.colorTextSecondary,
    '--wg-weekend': token.colorTextTertiary,
    '--wg-line': token.colorBorderSecondary,
    '--wg-total-tint': token.colorFillQuaternary,
    '--wg-today': token.colorPrimary,
    '--wg-today-bg': token.colorPrimaryBg,
    '--wg-under': token.colorWarning,
    '--wg-exact': token.colorSuccess,
    '--wg-over': token.colorError,
    '--wg-time-off-mark': token.colorWarning,
    '--wg-time-off-strong': token.colorWarningBorder,
    '--wg-time-off-soft': token.colorWarningBg,
    '--wg-pending-mark': token.yellow6,
    '--wg-pending-strong': token.yellow3,
    '--wg-pending-soft': token.yellow1,
  } as CSSProperties;
};
