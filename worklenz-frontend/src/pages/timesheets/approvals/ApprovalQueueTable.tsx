import { Avatar, Button, Table, Tag, Typography, theme } from '@/shared/antd-imports';
import type { TableColumnsType } from 'antd';
import { useTranslation } from 'react-i18next';
import { formatHours } from '@/features/timesheets/format-hours';
import { formatDeadline, formatStamp } from '@/features/timesheets/submit-state';
import type { IApprovalRow } from '@/types/timesheets/timesheets.types';
import { StatusTag } from './StatusTag';

interface ApprovalQueueTableProps {
  rows: IApprovalRow[];
  selected: string[];
  onSelect: (memberIds: string[]) => void;
  busy: boolean;
  onOpen: (row: IApprovalRow) => void;
  onApprove: (row: IApprovalRow) => void;
  onReject: (row: IApprovalRow) => void;
  onRemind: (row: IApprovalRow) => void;
}

/** Columns that give way on narrow screens. */
const WIDE = 'hidden md:table-cell';
const WIDER = 'hidden lg:table-cell';

export const memberName = (row: IApprovalRow): string => row.member.name ?? '—';

export const ApprovalQueueTable = ({
  rows,
  selected,
  onSelect,
  busy,
  onOpen,
  onApprove,
  onReject,
  onRemind,
}: ApprovalQueueTableProps) => {
  const { t } = useTranslation('timesheets');
  const { token } = theme.useToken();
  const hours = (seconds: number) =>
    t('approvals.hours', { hours: formatHours(seconds), defaultValue: '{{hours}} hrs' });

  const columns: TableColumnsType<IApprovalRow> = [
    {
      key: 'member',
      title: t('approvals.columns.member', { defaultValue: 'Member' }),
      render: (_, row) => {
        const name = (
          <span className="inline-flex items-center gap-2">
            <Avatar size="small" src={row.member.avatarUrl} alt="">
              {memberName(row).charAt(0)}
            </Avatar>
            {memberName(row)}
          </span>
        );
        // Only a week with a saved row has a detail view.
        return row.timesheetId ? (
          <Button type="link" style={{ padding: 0, height: 'auto' }} onClick={() => onOpen(row)}>
            {name}
          </Button>
        ) : (
          name
        );
      },
    },
    {
      key: 'reported',
      title: t('approvals.columns.reported', { defaultValue: 'Reported' }),
      render: (_, row) => hours(row.reportedSeconds),
    },
    {
      key: 'required',
      className: WIDE,
      title: t('approvals.columns.required', { defaultValue: 'Required' }),
      render: (_, row) => hours(row.requiredSeconds),
    },
    {
      key: 'available',
      title: t('approvals.columns.available', { defaultValue: 'Available' }),
      render: (_, row) => (
        <div>
          {hours(row.availableSeconds)}
          {row.short && (
            <div>
              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                {t('approvals.short.tag', { defaultValue: 'Submitted short' })}
              </Tag>
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'status',
      title: t('approvals.columns.status', { defaultValue: 'Status' }),
      render: (_, row) => (
        <div>
          <StatusTag status={row.status} />
          {row.resubmitted && (
            <div>
              <Typography.Text type="secondary">
                {t('approvals.resubmitted', { defaultValue: 'Resubmitted' })}
              </Typography.Text>
            </div>
          )}
          {row.status === 'open' && (
            <div style={{ color: row.overdue ? token.colorErrorText : token.colorTextSecondary }}>
              {row.overdue
                ? t('approvals.overdue', { defaultValue: 'Overdue' })
                : t('approvals.due', {
                    at: formatDeadline(row.submitDueAt),
                    defaultValue: 'Due {{at}}',
                  })}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'submittedAt',
      className: WIDER,
      title: t('approvals.columns.submittedAt', { defaultValue: 'Submitted at' }),
      render: (_, row) => (row.submittedAt ? formatStamp(row.submittedAt) : '—'),
    },
    {
      key: 'decidedBy',
      className: WIDE,
      title: t('approvals.columns.decidedBy', { defaultValue: 'Decided by' }),
      render: (_, row) => {
        if (!row.decision) return '—';
        return row.decision.auto
          ? t('approvals.automatic', { defaultValue: 'Automatically' })
          : (row.decision.by ?? '—');
      },
    },
    {
      key: 'actions',
      title: t('approvals.columns.actions', { defaultValue: 'Actions' }),
      align: 'right',
      render: (_, row) => {
        const name = memberName(row);
        const reject = (
          <Button
            size="small"
            danger
            disabled={busy}
            onClick={() => onReject(row)}
            aria-label={t('approvals.actions.rejectFor', { name, defaultValue: 'Reject {{name}}' })}
          >
            {t('approvals.actions.reject', { defaultValue: 'Reject' })}
          </Button>
        );
        return (
          <div className="flex flex-wrap justify-end gap-2">
            {row.status === 'submitted' && (
              <Button
                size="small"
                type="primary"
                disabled={busy}
                onClick={() => onApprove(row)}
                aria-label={t('approvals.actions.approveFor', {
                  name,
                  defaultValue: 'Approve {{name}}',
                })}
              >
                {t('approvals.actions.approve', { defaultValue: 'Approve' })}
              </Button>
            )}
            {/* Every week listed is inside the back window, so an approved one can still be rejected. */}
            {(row.status === 'submitted' || row.status === 'approved') && reject}
            {(row.status === 'open' || row.status === 'rejected') && (
              <Button
                size="small"
                disabled={busy || row.remindedToday}
                onClick={() => onRemind(row)}
                aria-label={
                  row.remindedToday
                    ? t('approvals.actions.remindedFor', {
                        name,
                        defaultValue: 'Reminded today: {{name}}',
                      })
                    : t('approvals.actions.remindFor', { name, defaultValue: 'Remind {{name}}' })
                }
              >
                {row.remindedToday
                  ? t('approvals.actions.reminded', { defaultValue: 'Reminded today' })
                  : t('approvals.actions.remind', { defaultValue: 'Remind' })}
              </Button>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <Table<IApprovalRow>
      size="small"
      pagination={false}
      rowKey={row => row.member.id}
      columns={columns}
      dataSource={rows}
      scroll={{ x: 'max-content' }}
      rowSelection={{
        selectedRowKeys: selected,
        onChange: keys => onSelect(keys.map(String)),
        // antd types these as CheckboxProps, which has no aria attributes; they reach the input all the same.
        getCheckboxProps: row =>
          ({
            'aria-label': t('approvals.select', {
              name: memberName(row),
              defaultValue: 'Select {{name}}',
            }),
          }) as object,
      }}
      locale={{
        emptyText: t('approvals.emptyFilter', { defaultValue: 'Nothing here for this filter.' }),
      }}
      aria-label={t('approvals.tableLabel', { defaultValue: 'Timesheets to review' })}
    />
  );
};
