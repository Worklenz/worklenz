import type { theme } from '@/shared/antd-imports';

/** The colors the editor stylesheet reads, taken from the active theme. */
export const docsSurfaceVars = (token: ReturnType<typeof theme.useToken>['token']) => {
  return {
    color: token.colorText,
    background: token.colorBgContainer,
    ['--docs-link' as string]: token.colorPrimary,
    ['--docs-text' as string]: token.colorText,
    ['--docs-muted' as string]: token.colorTextSecondary,
    ['--docs-hover' as string]: token.colorFillTertiary,
    ['--docs-active' as string]: token.colorPrimaryBg,
    ['--docs-border' as string]: token.colorBorderSecondary,
    ['--docs-surface' as string]: token.colorBgContainer,
    ['--docs-shadow' as string]: token.boxShadowSecondary,
    ['--docs-code-bg' as string]: token.colorFillSecondary,
    ['--docs-chip-bg' as string]: token.colorFillSecondary,
    ['--docs-chip-border' as string]: token.colorBorderSecondary,
  };
};
