import React, { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { theme } from '@/shared/antd-imports';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useGanttContext } from '../../context/gantt-context';
import { toIntlLocale } from '../../utils/intl-locale';
import {
  MARKER_ROW_HEIGHT,
  ProjectDateMarker,
  computeProjectDateMarkers,
  markerStripHeight,
  parseProjectDate,
} from './project-date-markers';

const DOT_SIZE = 7;

/**
 * Markers for the current project's start / end dates. Reads the dates from the project in
 * the store (the same one the settings modal and getProject() update), so an edit elsewhere
 * moves the markers without a reload.
 */
export const useProjectDateMarkers = () => {
  const { t, i18n } = useTranslation('gantt');
  const { timelineCalculator } = useGanttContext();
  const startValue = useAppSelector(state => state.projectReducer?.project?.start_date);
  const endValue = useAppSelector(state => state.projectReducer?.project?.end_date);
  const locale = toIntlLocale(i18n.language);

  return useMemo(() => {
    const startDate = parseProjectDate(startValue);
    const endDate = parseProjectDate(endValue);
    const format = (date: Date | null) =>
      date ? date.toLocaleDateString(locale, { day: 'numeric', month: 'short' }) : '';
    const markers = computeProjectDateMarkers({
      calculator: timelineCalculator,
      totalWidth: timelineCalculator ? timelineCalculator.getTotalWidth() : 0,
      startDate,
      endDate,
      labels: {
        start: t('projectDateMarkers.start', { date: format(startDate), defaultValue: 'Project start · {{date}}' }),
        end: t('projectDateMarkers.end', { date: format(endDate), defaultValue: 'Project end · {{date}}' }),
      },
    });
    return { markers, stripHeight: markerStripHeight(markers) };
  }, [timelineCalculator, startValue, endValue, locale, t]);
};

const useMarkerColor = () => theme.useToken().token.colorTextTertiary;

/** Dashed 1px vertical lines across every row of the chart. Sits under task bars and arrows. */
export const ProjectDateMarkerLines: React.FC<{ markers: ProjectDateMarker[] }> = memo(({ markers }) => {
  const color = useMarkerColor();
  if (markers.length === 0) return null;
  return (
    <div
      className="absolute top-0 left-0 bottom-0 pointer-events-none"
      style={{ width: '100%' }}
      data-testid="project-date-marker-lines"
    >
      {markers.map(marker => (
        <div
          key={marker.kind}
          data-testid={`project-${marker.kind}-line`}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: marker.x,
            width: 0,
            borderLeft: `1px dashed ${color}`,
            transform: 'translateX(-0.5px)',
          }}
        />
      ))}
    </div>
  );
});
ProjectDateMarkerLines.displayName = 'ProjectDateMarkerLines';

/** Header strip under the date columns: a dot on the line plus its label. */
export const ProjectDateMarkerHeader: React.FC<{
  markers: ProjectDateMarker[];
  height: number;
  width: number;
}> = memo(({ markers, height, width }) => {
  const { token } = theme.useToken();
  const color = token.colorTextTertiary;
  if (markers.length === 0) return null;
  return (
    <div
      className="flex-shrink-0"
      data-testid="project-date-marker-header"
      style={{ position: 'relative', width, height, overflow: 'hidden' }}
    >
      {markers.map(marker => (
        <React.Fragment key={marker.kind}>
          <div
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: marker.x,
              borderLeft: `1px dashed ${color}`,
              transform: 'translateX(-0.5px)',
            }}
          />
          <div
            data-testid={`project-${marker.kind}-dot`}
            style={{
              position: 'absolute',
              top: marker.stack * MARKER_ROW_HEIGHT + (MARKER_ROW_HEIGHT - DOT_SIZE) / 2,
              left: marker.x - DOT_SIZE / 2,
              width: DOT_SIZE,
              height: DOT_SIZE,
              borderRadius: '50%',
              backgroundColor: color,
            }}
          />
          <span
            data-testid={`project-${marker.kind}-label`}
            style={{
              position: 'absolute',
              top: marker.stack * MARKER_ROW_HEIGHT,
              height: MARKER_ROW_HEIGHT,
              lineHeight: `${MARKER_ROW_HEIGHT}px`,
              fontSize: 11,
              whiteSpace: 'nowrap',
              color: token.colorTextSecondary,
              ...(marker.flip
                ? { right: width - marker.x + DOT_SIZE }
                : { left: marker.x + DOT_SIZE }),
            }}
          >
            {marker.label}
          </span>
        </React.Fragment>
      ))}
    </div>
  );
});
ProjectDateMarkerHeader.displayName = 'ProjectDateMarkerHeader';
