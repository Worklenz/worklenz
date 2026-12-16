import React from 'react';
import { useTranslation } from 'react-i18next';
import { Flex, Tag } from '@/shared/antd-imports';
import type { TimeOffStatus } from '@/api/schedule/scheduleApi';

const COLORS: Record<TimeOffStatus, string> = {
  pending: 'orange',
  approved: 'green',
  rejected: 'red',
  cancelled: 'default',
};

interface Props {
  /** Rows from an older server have no status and were always approved. */
  status?: TimeOffStatus;
  overdue?: boolean;
}

const TimeOffStatusTag: React.FC<Props> = ({ status = 'approved', overdue }) => {
  const { t } = useTranslation('home');
  const labels: Record<TimeOffStatus, string> = {
    pending: t('myTeam.timeOff.statusPending', { defaultValue: 'Pending' }),
    approved: t('myTeam.timeOff.statusApproved', { defaultValue: 'Approved' }),
    rejected: t('myTeam.timeOff.statusRejected', { defaultValue: 'Rejected' }),
    cancelled: t('myTeam.timeOff.statusCancelled', { defaultValue: 'Cancelled' }),
  };

  return (
    <Flex gap={4} wrap="wrap">
      <Tag color={COLORS[status]} style={{ marginInlineEnd: 0 }}>
        {labels[status]}
      </Tag>
      {status === 'pending' && overdue && (
        <Tag color="red" style={{ marginInlineEnd: 0 }}>
          {t('myTeam.timeOff.overdue', { defaultValue: 'Overdue' })}
        </Tag>
      )}
    </Flex>
  );
};

export default TimeOffStatusTag;
