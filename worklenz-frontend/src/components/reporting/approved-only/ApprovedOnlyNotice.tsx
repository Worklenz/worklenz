import { Flex, Switch, Tag, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { setShowAllTime } from '@/features/reporting/approved-only/approved-only.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import type { IApprovedOnlyMeta } from '@/types/common.types';

const hours = (seconds: number): string => String(Math.round((seconds / 3600) * 10) / 10);

/**
 * The header of a report while the organization counts approved time only: the label, the hours
 * still waiting for approval and, for Owners and Admins, the switch to see everything.
 */
export const ApprovedOnlyNotice = ({ meta }: { meta?: IApprovedOnlyMeta }) =>
  meta ? <Notice meta={meta} /> : null;

const Notice = ({ meta }: { meta: IApprovedOnlyMeta }) => {
  const { t } = useTranslation('time-report');
  const dispatch = useAppDispatch();
  const showAll = useAppSelector(state => state.approvedOnlyReducer.showAll);
  const switchLabel = t('approvedOnly.showAll', { defaultValue: 'Show all logged time' });

  return (
    <Flex wrap="wrap" align="center" gap={12} style={{ marginBottom: 12 }} role="status">
      {meta.applied ? (
        <>
          <Tag color="blue" style={{ margin: 0 }}>
            {t('approvedOnly.label', { defaultValue: 'Approved time only' })}
          </Tag>
          <Typography.Text type="secondary">
            {t('approvedOnly.pending', {
              hours: hours(meta.pending_seconds),
              defaultValue: '{{hours}} hrs pending approval',
            })}
          </Typography.Text>
        </>
      ) : (
        <Tag style={{ margin: 0 }}>
          {t('approvedOnly.allTime', { defaultValue: 'All logged time' })}
        </Tag>
      )}
      {meta.can_show_all && (
        <Flex align="center" gap={8}>
          <Switch
            size="small"
            checked={showAll}
            onChange={checked => dispatch(setShowAllTime(checked))}
            aria-label={switchLabel}
          />
          <Typography.Text>{switchLabel}</Typography.Text>
        </Flex>
      )}
    </Flex>
  );
};
