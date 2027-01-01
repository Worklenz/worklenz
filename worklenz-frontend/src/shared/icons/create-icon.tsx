import { forwardRef, type CSSProperties, type HTMLAttributes } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface IconProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'color'> {
  spin?: boolean;
  rotate?: number;
  twoToneColor?: string;
}

interface IconOptions {
  spin?: boolean;
  solid?: boolean;
}

// Lucide draws inside a padded 24px box, so 1.15em matches the visual size of
// the previous glyphs: a 14px icon lands on a crisp 16px.
const GLYPH_SIZE = '1.15em';
const STROKE_WIDTH = 1.75;

/** Wraps a Lucide glyph in the markup and props that Ant Design icons expose. */
export const createIcon = (name: string, Glyph: LucideIcon, options: IconOptions = {}) => {
  const Icon = forwardRef<HTMLSpanElement, IconProps>(
    ({ className, spin, rotate, twoToneColor, style, tabIndex, onClick, ...rest }, ref) => {
      const isSpinning = spin ?? options.spin ?? false;
      const classes = ['anticon', `anticon-${name}`, isSpinning && 'anticon-spin', className]
        .filter(Boolean)
        .join(' ');
      const wrapperStyle: CSSProperties | undefined = twoToneColor
        ? { color: twoToneColor, ...style }
        : style;

      return (
        <span
          role="img"
          aria-label={name}
          {...rest}
          ref={ref}
          tabIndex={tabIndex ?? (onClick ? -1 : undefined)}
          onClick={onClick}
          className={classes}
          style={wrapperStyle}
        >
          <Glyph
            data-icon={name}
            size={GLYPH_SIZE}
            strokeWidth={STROKE_WIDTH}
            fill={options.solid ? 'currentColor' : 'none'}
            style={rotate ? { transform: `rotate(${rotate}deg)` } : undefined}
            aria-hidden="true"
            focusable="false"
          />
        </span>
      );
    }
  );
  Icon.displayName = `${Glyph.displayName ?? name}Icon`;
  return Icon;
};
