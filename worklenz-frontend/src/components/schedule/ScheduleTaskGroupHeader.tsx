import React from 'react';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import { SOFT_COLOR_CLASS, softColorVars } from '@/utils/soft-color';
import { useAppSelector } from '@/hooks/useAppSelector';

interface ScheduleTaskGroupHeaderProps {
  group: {
    id: string;
    name: string;
    tasks?: any[];
    color_code?: string;
  };
  isCollapsed: boolean;
  onToggle: () => void;
}

const ScheduleTaskGroupHeader: React.FC<ScheduleTaskGroupHeaderProps> = ({
  group,
  isCollapsed,
  onToggle,
}) => {
  const { t } = useTranslation('schedule');
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const isDarkMode = themeMode === 'dark';

  const taskCount = group.tasks?.length || 0;
  const headerTextColor = 'var(--wl-text)';

  return (
    <div className="relative flex items-center">
      <div
        className="inline-flex w-max items-center px-1 cursor-pointer pr-2"
        style={{
          backgroundColor: 'var(--wl-surface)',
          color: headerTextColor,
          position: 'sticky',
          left: 0,
          top: 0,
          zIndex: 25,
          height: '36px',
          minHeight: '36px',
          maxHeight: '36px',
        }}
        onClick={onToggle}
      >
        {/* Chevron button - matching TaskGroupHeader spacing */}
        <div style={{ width: '20px' }} className="flex items-center justify-center">
          <button
            className="p-0 rounded-sm hover:[box-shadow:var(--wl-shadow-lg)] hover:scale-105 transition-all duration-300 ease-out"
            style={{ backgroundColor: 'transparent', color: headerTextColor }}
            onClick={e => {
              e.stopPropagation();
              onToggle();
            }}
          >
            <div
              className="transition-transform duration-300 ease-out"
              style={{
                transform: isCollapsed ? 'rotate(0deg)' : 'rotate(90deg)',
                transformOrigin: 'center',
              }}
            >
              <ChevronRightIcon className="h-3 w-3" style={{ color: headerTextColor }} />
            </div>
          </button>
        </div>

        {/* Group name and count - matching TaskGroupHeader layout */}
        <div className="flex items-center flex-1 ml-1">
          <div className="flex items-center">
            <span
              className={`${SOFT_COLOR_CLASS} inline-flex items-center gap-1.5 h-6 px-2 rounded-md text-xs font-semibold`}
              style={softColorVars(group.color_code)}
            >
              <span aria-hidden="true" className="wl-dot" />
              {group.name}
            </span>
            <span className="ml-2 text-xs tabular-nums" style={{ color: 'var(--wl-text-3)' }}>
              {taskCount}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ScheduleTaskGroupHeader;
