import { Tooltip, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';

interface EstimatedVsActualCellProps {
  actualTime: number | null;
  actualTimeString: string | null;
  estimatedTime: number | null;
  estimatedTimeString: string | null;
}

const MAX_BAR_WIDTH = 200;

const EstimatedVsActualCell = ({
  actualTime,
  actualTimeString,
  estimatedTime,
  estimatedTimeString,
}: EstimatedVsActualCellProps) => {
  const { t } = useTranslation('reporting-projects');

  const estimatedValue = estimatedTime ?? 0;
  const actualValue = actualTime ?? 0;

  if (!estimatedValue && !actualValue) {
    return <Typography.Text>-</Typography.Text>;
  }

  const maxValue = Math.max(estimatedValue, actualValue, 1);
  const estimatedPercent = estimatedValue ? (estimatedValue / maxValue) * 100 : 0;
  const actualPercent = actualValue ? (actualValue / maxValue) * 100 : 0;

  const estimatedLabel = `${t('estimatedText', { defaultValue: 'Estimated' })}: ${estimatedTimeString ?? '-'}`;
  const actualLabel = `${t('actualText', { defaultValue: 'Actual' })}: ${actualTimeString ?? '-'}`;

  const renderBar = (label: string, value: string, percent: number, isActual: boolean) => (
    <Tooltip title={label}>
      <div className="wl-compare-row" role="img" aria-label={label}>
        <span className="wl-compare-track">
          <i
            className={isActual ? 'wl-compare-actual' : 'wl-compare-planned'}
            style={{ width: `${Math.max(percent, percent > 0 ? 3 : 0)}%` }}
          />
        </span>
        <span className={isActual ? 'wl-compare-value is-actual' : 'wl-compare-value'}>{value}</span>
      </div>
    </Tooltip>
  );

  return (
    <div className="wl-compare" style={{ maxWidth: MAX_BAR_WIDTH }}>
      {renderBar(estimatedLabel, estimatedTimeString ?? '-', estimatedPercent, false)}
      {renderBar(actualLabel, actualTimeString ?? '-', actualPercent, true)}
    </div>
  );
};

export default EstimatedVsActualCell;
