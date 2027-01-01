import { forwardRef } from 'react';
import { Tag as AntTag } from 'antd/es';
import type { TagProps } from 'antd/es';
import { SOFT_COLOR_CLASS, softColorVars } from '@/utils/soft-color';

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const SoftTag = forwardRef<HTMLSpanElement, TagProps>(({ color, className, style, ...rest }, ref) => {
  // Preset names ("blue", "success") already render as tints.
  if (!color || !HEX_COLOR.test(color)) {
    return <AntTag {...rest} ref={ref} color={color} className={className} style={style} />;
  }
  return (
    <AntTag
      {...rest}
      ref={ref}
      bordered={false}
      className={[SOFT_COLOR_CLASS, className].filter(Boolean).join(' ')}
      style={{ ...style, ...softColorVars(color), backgroundColor: undefined, color: undefined }}
    />
  );
});
SoftTag.displayName = 'Tag';

/** Tag that shows a saved hex color as a quiet tint instead of a solid block. */
export const Tag = Object.assign(SoftTag, { CheckableTag: AntTag.CheckableTag });
