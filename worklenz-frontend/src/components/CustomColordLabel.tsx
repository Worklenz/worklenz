import React from 'react';
import { Tooltip } from '@/shared/antd-imports';
import { Label } from '@/types/task-management.types';
import { ITaskLabel } from '@/types/tasks/taskLabel.types';
import { SOFT_COLOR_CLASS, softColorVars } from '@/utils/soft-color';
import { decodeHtmlEntities } from '@/utils/html-entities';

interface CustomColordLabelProps {
  label: Label | ITaskLabel;
  isDarkMode?: boolean;
}

const CustomColordLabel = React.forwardRef<HTMLSpanElement, CustomColordLabelProps>(
  ({ label, isDarkMode = false }, ref) => {
    // Handle different color property names for different types
    const backgroundColor = (label as Label).color || (label as ITaskLabel).color_code || '#6b7280'; // Default to gray-500 if no color

    const decodedName = decodeHtmlEntities(label.name);

    return (
      <Tooltip title={decodedName}>
        <span
          ref={ref}
          className={`${SOFT_COLOR_CLASS} inline-flex items-center h-5 px-1.5 rounded text-xs font-medium shrink-0`}
          style={{
            ...softColorVars(backgroundColor),
            maxWidth: '120px', // Asana-style max-width to prevent long labels from consuming too much space
          }}
        >
          <span 
            className="truncate"
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {decodedName}
          </span>
        </span>
      </Tooltip>
    );
  }
);

CustomColordLabel.displayName = 'CustomColordLabel';

export default CustomColordLabel;
