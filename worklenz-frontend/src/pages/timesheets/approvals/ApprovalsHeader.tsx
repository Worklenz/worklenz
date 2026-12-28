import { Button, Select, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import type { IApprovalQueue, TimesheetStatus } from '@/types/timesheets/timesheets.types';
import { STATUS_LABELS } from './StatusTag';

export type StatusFilter = TimesheetStatus | 'all';

const FILTERS: StatusFilter[] = ['all', 'submitted', 'open', 'approved', 'rejected'];

interface ApprovalsHeaderProps {
  queue: IApprovalQueue;
  filter: StatusFilter;
  onFilter: (filter: StatusFilter) => void;
  teamId: string | undefined;
  onTeam: (teamId: string | undefined) => void;
  selected: number;
  approvable: number;
  remindable: number;
  busy: boolean;
  onApproveSelected: () => void;
  onRemindSelected: () => void;
  onClear: () => void;
}

export const ApprovalsHeader = ({
  queue,
  filter,
  onFilter,
  teamId,
  onTeam,
  selected,
  approvable,
  remindable,
  busy,
  onApproveSelected,
  onRemindSelected,
  onClear,
}: ApprovalsHeaderProps) => {
  const { t } = useTranslation('timesheets');
  const total = queue.rows.length;
  const { open, submitted } = queue.counts;

  return (
    <div className="flex flex-col gap-3">
      <div>
        <Typography.Text strong>
          {t('approvals.summary.submitted', {
            done: total - open,
            total,
            defaultValue: '{{done}} of {{total}} submitted',
          })}
        </Typography.Text>
        <Typography.Text type="secondary">
          {' · '}
          {t('approvals.summary.waiting', { total: submitted, defaultValue: '{{total}} waiting' })}
        </Typography.Text>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label={t('approvals.filters.label', { defaultValue: 'Filter by status' })}
          className="flex flex-wrap gap-2"
        >
          {FILTERS.map(key => (
            <Button
              key={key}
              size="small"
              shape="round"
              type={filter === key ? 'primary' : 'default'}
              aria-pressed={filter === key}
              onClick={() => onFilter(key)}
            >
              {key === 'all'
                ? t('approvals.filters.all', { defaultValue: 'All' })
                : t(`approvals.status.${key}`, { defaultValue: STATUS_LABELS[key].label })}{' '}
              {key === 'all' ? total : queue.counts[key]}
            </Button>
          ))}
        </div>
        {(queue.teams.length > 1 || teamId) && (
          <Select
            aria-label={t('approvals.filters.team', { defaultValue: 'Team' })}
            className="w-full sm:w-56"
            value={teamId ?? ''}
            onChange={value => onTeam(value || undefined)}
            options={[
              { value: '', label: t('approvals.filters.allTeams', { defaultValue: 'All teams' }) },
              ...queue.teams.map(team => ({ value: team.id, label: team.name })),
            ]}
          />
        )}
      </div>
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        {selected > 0 ? (
          <>
            <Typography.Text type="secondary">
              {t('approvals.bulk.selected', {
                total: selected,
                defaultValue: '{{total}} selected',
              })}
            </Typography.Text>
            <Button
              size="small"
              type="primary"
              disabled={approvable === 0 || busy}
              onClick={onApproveSelected}
            >
              {t('approvals.bulk.approve', {
                total: approvable,
                defaultValue: 'Approve selected ({{total}})',
              })}
            </Button>
            <Button size="small" disabled={remindable === 0 || busy} onClick={onRemindSelected}>
              {t('approvals.bulk.remind', {
                total: remindable,
                defaultValue: 'Remind selected ({{total}})',
              })}
            </Button>
            <Button size="small" type="text" onClick={onClear}>
              {t('approvals.bulk.clear', { defaultValue: 'Clear' })}
            </Button>
          </>
        ) : (
          <Typography.Text type="secondary">
            {t('approvals.bulk.hint', {
              defaultValue: 'Select rows to approve or remind in bulk.',
            })}
          </Typography.Text>
        )}
      </div>
    </div>
  );
};
