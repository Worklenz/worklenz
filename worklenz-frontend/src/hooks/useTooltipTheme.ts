import { theme } from '@/shared/antd-imports';
import type { TooltipProps } from 'antd';
import { useAppSelector } from '@/hooks/useAppSelector';

const { useToken } = theme;

// Tooltips take their look from `theme.config.ts`. `tooltipProps` stays so that
// callers have one place to hang shared tooltip behavior on.
const TOOLTIP_PROPS: Pick<TooltipProps, 'color' | 'styles'> = {};

export const useTooltipTheme = () => {
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const { token } = useToken();
  const isDark = themeMode === 'dark';

  return { tooltipProps: TOOLTIP_PROPS, isDark, token };
};
