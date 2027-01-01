import React, { memo, useState } from 'react';
import { Button, Dropdown, Space } from '@/shared/antd-imports';
import { ZoomInOutlined, ZoomOutOutlined, ExpandOutlined, ExportOutlined } from '@/shared/icons';
import { GanttViewMode, GanttGroupingMode, PhaseSortMode } from '../../types/gantt-types';
import { RoadmapExportFormat } from '../../utils/roadmap-export';
import { useTranslation } from 'react-i18next';
import RoadmapLayoutControl from './RoadmapLayoutControl';
import AssigneeScopeIndicator from '@/components/task-management/assignee-scope-indicator';

interface GanttToolbarProps {
  viewMode: GanttViewMode;
  groupingMode: GanttGroupingMode;
  onViewModeChange: (mode: GanttViewMode) => void;
  onGroupingModeChange: (mode: GanttGroupingMode) => void;
  phaseSortMode: PhaseSortMode;
  onPhaseSortModeChange: (mode: PhaseSortMode) => void;
  dateRange?: { start: Date; end: Date };
  onScrollToToday?: () => void;
  onToggleFullscreen?: () => void;
  onExport?: (format: RoadmapExportFormat) => void;
  exporting?: boolean;
  exportDisabled?: boolean;
  projectId?: string;
}

// The look comes from `.wl-segmented` in styles/views.css.
interface PillOption<T extends string> {
  label: string;
  value: T;
}

interface PillToggleGroupProps<T extends string> {
  value: T;
  options: PillOption<T>[];
  onChange: (value: T) => void;
}

function PillToggleGroup<T extends string>({ value, options, onChange }: PillToggleGroupProps<T>) {
  return (
    <div className="wl-segmented" role="group">
      {options.map(opt => (
        <button
          key={opt.value}
          type="button"
          className={value === opt.value ? 'is-active' : undefined}
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

const ZOOM_ORDER: GanttViewMode[] = ['day', 'week', 'month'];

const GanttToolbar: React.FC<GanttToolbarProps> = memo(
  ({
    viewMode,
    groupingMode,
    onViewModeChange,
    onGroupingModeChange,
    phaseSortMode,
    onPhaseSortModeChange,
    onScrollToToday,
    onToggleFullscreen,
    onExport,
    exporting = false,
    exportDisabled = false,
    projectId,
  }) => {
    const { t } = useTranslation('gantt');
    const [isTodaySelected, setIsTodaySelected] = useState(false);

    const zoomIndex = ZOOM_ORDER.indexOf(viewMode);

    const handleZoomIn = () => {
      if (zoomIndex > 0) {
        setIsTodaySelected(false);
        onViewModeChange(ZOOM_ORDER[zoomIndex - 1]);
      }
    };

    const handleZoomOut = () => {
      if (zoomIndex < ZOOM_ORDER.length - 1) {
        setIsTodaySelected(false);
        onViewModeChange(ZOOM_ORDER[zoomIndex + 1]);
      }
    };

    const handleTodayClick = () => {
      setIsTodaySelected(true);
      onScrollToToday?.();
    };

    return (
      <div className="wl-view-bar">
        <div className="flex flex-wrap items-center gap-2">
          <AssigneeScopeIndicator />
          {/* Grouping Mode Selector */}
          <span className="wl-bar-label">
            {t('toolbar.viewBy', { defaultValue: 'View by' })}
          </span>
          <PillToggleGroup
            value={groupingMode}
            onChange={mode => {
              setIsTodaySelected(false);
              onGroupingModeChange(mode);
            }}
            options={[
              { label: t('grouping.phase', { defaultValue: 'Phase' }), value: 'phase' },
              { label: t('grouping.status', { defaultValue: 'Status' }), value: 'status' },
              { label: t('grouping.priority', { defaultValue: 'Priority' }), value: 'priority' },
            ]}
          />

          {/* Phase sort mode — only meaningful when grouped by Phase */}
          {groupingMode === 'phase' && (
            <>
              <span className="wl-bar-label">
                {t('toolbar.sortBy', { defaultValue: 'Sort by' })}
              </span>
              <PillToggleGroup
                value={phaseSortMode}
                onChange={onPhaseSortModeChange}
                options={[
                  { label: t('toolbar.sortManual', { defaultValue: 'Manual' }), value: 'manual' },
                  { label: t('toolbar.sortChronological', { defaultValue: 'Chronological' }), value: 'chronological' },
                ]}
              />
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {projectId && <RoadmapLayoutControl projectId={projectId} />}
          <Dropdown
            disabled={exportDisabled || exporting || !onExport}
            menu={{
              items: [
                { key: 'pdf', label: t('toolbar.exportPdf', { defaultValue: 'PDF' }) },
                { key: 'excel', label: t('toolbar.exportExcel', { defaultValue: 'Excel' }) },
              ],
              onClick: ({ key }) => {
                if (key === 'pdf' || key === 'excel') {
                  window.setTimeout(() => onExport?.(key === 'pdf' ? 'pdf' : 'xlsx'), 0);
                }
              },
            }}
            trigger={['click']}
          >
            <Button
              size="small"
              icon={<ExportOutlined />}
              loading={exporting}
              disabled={exportDisabled || !onExport}
              aria-haspopup="menu"
              aria-label={t('toolbar.exportRoadmap', { defaultValue: 'Export roadmap' })}
              title={t('toolbar.exportRoadmapHint', {
                defaultValue: 'Download this roadmap as a PDF or Excel file',
              })}
            >
              {t('toolbar.export', { defaultValue: 'Export' })}
            </Button>
          </Dropdown>
          {/* Zoom in/out + fullscreen — same circular icon-button style as Planner > Timeline.
              This is now the only way to switch Day/Week/Month (the separate pill toggle for
              it was removed), so it remains even though the buttons look secondary. */}
          <Space size={2}>
            <Button
              type="text"
              size="small"
              icon={<ZoomInOutlined />}
              onClick={handleZoomIn}
              disabled={zoomIndex === 0}
              title={t('toolbar.zoomIn', { defaultValue: 'Zoom In' })}
            />
            <Button
              type="text"
              size="small"
              icon={<ZoomOutOutlined />}
              onClick={handleZoomOut}
              disabled={zoomIndex === ZOOM_ORDER.length - 1}
              title={t('toolbar.zoomOut', { defaultValue: 'Zoom Out' })}
            />
            <Button
              type="text"
              size="small"
              icon={<ExpandOutlined />}
              onClick={onToggleFullscreen}
              title={t('toolbar.fullscreen', { defaultValue: 'Fullscreen' })}
            />
          </Space>

          <Button
            size="small"
            className={isTodaySelected ? 'wl-btn-on' : undefined}
            onClick={handleTodayClick}
          >
            {t('toolbar.today', { defaultValue: 'Today' })}
          </Button>
        </div>
      </div>
    );
  }
);

GanttToolbar.displayName = 'GanttToolbar';

export default GanttToolbar;
