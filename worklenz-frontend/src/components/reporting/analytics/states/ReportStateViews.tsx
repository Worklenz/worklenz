import React from 'react';
import {
  BarChartOutlined,
  Button,
  ExclamationCircleOutlined,
  Flex,
  Typography,
} from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/EmptyState';
import { SkeletonRows } from '@/components/SkeletonRows';

const { Text } = Typography;

/** Bar heights in percent, so the placeholder looks like a chart. */
const SKELETON_BARS = [46, 72, 58, 88, 64, 40, 76, 52, 68, 34];

export const ReportLoadingSkeleton: React.FC<{ rows?: number }> = ({ rows = 4 }) => (
  <div className="wl-report-stack" aria-busy="true">
    <div className="wl-stats wl-kpis" aria-hidden>
      {[0, 1, 2, 3].map(index => (
        <div key={index} className="wl-stat">
          <span className="wl-skeleton" style={{ width: '46%' }} />
          <span className="wl-skeleton" style={{ width: '30%', height: 20, marginTop: 12 }} />
        </div>
      ))}
    </div>
    <div className="wl-panel wl-chart-panel" aria-hidden>
      <div className="wl-chart-skeleton">
        {SKELETON_BARS.map((height, index) => (
          <span key={index} className="wl-skeleton" style={{ height: `${height}%` }} />
        ))}
      </div>
    </div>
    <div className="wl-panel">
      <SkeletonRows rows={rows} />
    </div>
  </div>
);

interface ReportEmptyStateProps {
  title?: string;
  description?: string;
  ctaLabel?: string;
  onCta?: () => void;
}

export const ReportEmptyState: React.FC<ReportEmptyStateProps> = ({
  title,
  description,
  ctaLabel,
  onCta,
}) => {
  const { t } = useTranslation('reporting-analytics');

  return (
    <div className="wl-panel">
      <EmptyState
        icon={<BarChartOutlined />}
        title={title ?? t('emptyTitle', { defaultValue: 'No data for this time period' })}
        text={
          description ??
          t('emptyDescription', {
            defaultValue: 'Try adjusting filters or selecting another project.',
          })
        }
        action={
          onCta && (
            <Button onClick={onCta}>
              {ctaLabel ?? t('emptyCta', { defaultValue: 'Clear filters' })}
            </Button>
          )
        }
      />
    </div>
  );
};

interface ReportErrorStateProps {
  message?: string;
  onRetry?: () => void;
}

export const ReportErrorState: React.FC<ReportErrorStateProps> = ({ message, onRetry }) => {
  const { t } = useTranslation('reporting-analytics');

  return (
    <div className="wl-panel" role="alert">
      <EmptyState
        icon={<ExclamationCircleOutlined />}
        title={t('errorTitle', { defaultValue: 'Something went wrong' })}
        text={
          message ??
          t('errorDescription', {
            defaultValue: 'We could not load this report. Please try again.',
          })
        }
        action={
          onRetry && (
            <Button onClick={onRetry}>{t('retry', { defaultValue: 'Retry' })}</Button>
          )
        }
      />
    </div>
  );
};

/** Compact empty state for use inside a chart card. */
export const InChartEmptyState: React.FC<{ message?: string }> = ({ message }) => {
  const { t } = useTranslation('reporting-analytics');
  return (
    <Flex align="center" justify="center" style={{ minHeight: 220, width: '100%' }}>
      <Text type="secondary">
        {message ?? t('inChartEmpty', { defaultValue: 'No data for this time period' })}
      </Text>
    </Flex>
  );
};
