import { useState } from 'react';
import dayjs, { Dayjs } from 'dayjs';
import { Alert, Button, DatePicker, Flex, Table, Typography } from '@/shared/antd-imports';
import { DownloadOutlined } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useGetComplianceReportQuery } from '@/api/timesheets/timesheets.api';
import config from '@/config/env';
import { API_BASE_URL } from '@/shared/constants';
import type { IComplianceCounts, IComplianceReport } from '@/types/timesheets/timesheets.types';

const exportUrl = `${config.apiUrl}${API_BASE_URL}/timesheets/compliance/export`;
const DATE = 'YYYY-MM-DD';

type Row = IComplianceCounts & { key: string; name: string; total?: boolean };

/**
 * Submission and approval compliance by team for a range of weeks. The server decides who is
 * counted: Owners and Admins see the organization, Team Leads the people who report to them.
 */
export const TimesheetComplianceReport = () => {
  const { t } = useTranslation('timesheets');
  /** Undefined asks for the server's default, the last four weeks. */
  const [range, setRange] = useState<{ from: string; to: string }>();
  const { data, isFetching, isError, error, refetch } = useGetComplianceReportQuery(range, {
    refetchOnMountOrArgChange: 30,
  });
  const report: IComplianceReport | undefined = isError ? undefined : data;

  const lag = (seconds: number | null) => {
    if (seconds === null) return '—';
    const hours = seconds / 3600;
    return hours < 24
      ? t('compliance.lagHours', {
          value: Math.round(hours * 10) / 10,
          defaultValue: '{{value}} hrs',
        })
      : t('compliance.lagDays', {
          value: Math.round((hours / 24) * 10) / 10,
          defaultValue: '{{value}} days',
        });
  };

  const count = (key: keyof IComplianceCounts, title: string) => ({
    key,
    title,
    dataIndex: key,
    align: 'right' as const,
  });

  const columns = [
    { key: 'name', title: t('compliance.team', { defaultValue: 'Team' }), dataIndex: 'name' },
    count('members', t('compliance.members', { defaultValue: 'Members' })),
    count('due', t('compliance.due', { defaultValue: 'Weeks due' })),
    count('onTime', t('compliance.onTime', { defaultValue: 'On time' })),
    count('late', t('compliance.late', { defaultValue: 'Late' })),
    count('missing', t('compliance.missing', { defaultValue: 'Missing' })),
    count('approved', t('compliance.approved', { defaultValue: 'Approved' })),
    count('rejected', t('compliance.rejected', { defaultValue: 'Rejected' })),
    {
      ...count(
        'approvalLagSeconds',
        t('compliance.lag', { defaultValue: 'Average approval lag' })
      ),
      render: lag,
    },
  ];

  const rows: Row[] = report?.teams.length
    ? [
        ...report.teams.map(team => ({ ...team, key: team.teamId })),
        {
          ...report.total,
          key: 'total',
          total: true,
          name: t('compliance.total', { defaultValue: 'Total' }),
        },
      ]
    : [];

  const shown: [Dayjs, Dayjs] | null = report
    ? [dayjs(report.from), dayjs(report.to).add(6, 'day')]
    : null;
  const message = (error as { data?: { message?: string } } | undefined)?.data?.message;

  return (
    <Flex vertical gap={12}>
      <Flex wrap="wrap" justify="space-between" align="center" gap={12}>
        <DatePicker.RangePicker
          allowClear={false}
          value={shown}
          aria-label={t('compliance.range', { defaultValue: 'Weeks to report' })}
          onChange={dates => {
            if (dates?.[0] && dates[1]) {
              setRange({ from: dates[0].format(DATE), to: dates[1].format(DATE) });
            }
          }}
        />
        <Button
          icon={<DownloadOutlined />}
          disabled={!report || isFetching}
          onClick={() => {
            if (!report) return;
            const params = new URLSearchParams({ from: report.from, to: report.to });
            window.location.href = `${exportUrl}?${params.toString()}`;
          }}
        >
          {t('compliance.export', { defaultValue: 'Export CSV' })}
        </Button>
      </Flex>

      {report && (
        <Typography.Text type="secondary">
          {report.scope === 'reports'
            ? t('compliance.scopeReports', {
                defaultValue: 'Only the people who report to you. One week of one person counts once.',
              })
            : t('compliance.scopeOrganization', {
                defaultValue:
                  'Someone in several teams appears in each and counts once in the total.',
              })}
        </Typography.Text>
      )}

      {isError ? (
        <Alert
          type="error"
          showIcon
          message={
            message ??
            t('compliance.loadError', { defaultValue: 'Could not load the compliance report' })
          }
          action={
            <Button
              size="small"
              onClick={() => {
                if (range) setRange(undefined);
                else void refetch();
              }}
            >
              {t('common.retry', { defaultValue: 'Try again' })}
            </Button>
          }
        />
      ) : (
        <Table<Row>
          size="small"
          loading={isFetching}
          columns={columns}
          dataSource={rows}
          pagination={false}
          scroll={{ x: 'max-content' }}
          onRow={row => (row.total ? { style: { fontWeight: 600 } } : {})}
          locale={{
            emptyText: t('compliance.empty', { defaultValue: 'No weeks were due in this range' }),
          }}
        />
      )}
    </Flex>
  );
};
