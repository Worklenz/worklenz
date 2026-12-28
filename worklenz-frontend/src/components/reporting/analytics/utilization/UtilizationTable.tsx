import React, { useMemo } from 'react';
import { Avatar, Flex, Table, Tag, Typography, theme } from '@/shared/antd-imports';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';
import { getClientTablePagination } from '@/lib/reporting/analytics-table-pagination';
import { utilizationPctColor } from '@/lib/reporting/analytics-table-value-colors';
import type {
  UtilizationMemberRow,
  UtilizationStatus,
} from '@/types/reporting/analytics-utilization.types';

const { Text } = Typography;

interface UtilizationTableProps {
  members: UtilizationMemberRow[];
  loading?: boolean;
}

const statusTagColor = (status: UtilizationStatus): string => {
  if (status === 'over') return 'error';
  if (status === 'optimal') return 'success';
  return 'warning';
};

const fmtHours = (value: number): string => `${Number(value.toFixed(1))}h`;

export const UtilizationTable: React.FC<UtilizationTableProps> = ({ members, loading }) => {
  const { t } = useTranslation('reporting-analytics');
  const { token } = theme.useToken();
  const statusTagStyles = useMemo<Record<UtilizationStatus, React.CSSProperties>>(
    () => ({
      over: {
        backgroundColor: token.colorErrorBg,
        borderColor: token.colorErrorBorder,
        color: token.colorErrorText,
      },
      optimal: {
        backgroundColor: token.colorSuccessBg,
        borderColor: token.colorSuccessBorder,
        color: token.colorSuccessText,
      },
      under: {
        backgroundColor: token.colorWarningBg,
        borderColor: token.colorWarningBorder,
        color: token.colorWarningText,
      },
    }),
    [
      token.colorErrorBg,
      token.colorErrorBorder,
      token.colorErrorText,
      token.colorSuccessBg,
      token.colorSuccessBorder,
      token.colorSuccessText,
      token.colorWarningBg,
      token.colorWarningBorder,
      token.colorWarningText,
    ]
  );

  const columns: ColumnsType<UtilizationMemberRow> = useMemo(
    () => [
      {
        title: t('utilColMember', { defaultValue: 'Team Member' }),
        dataIndex: 'member_name',
        key: 'member_name',
        width: 180,
        ellipsis: true,
        sorter: (a, b) => a.member_name.localeCompare(b.member_name),
        render: (name: string, record) => (
          <Flex align="center" gap={8} style={{ width: '100%', minWidth: 0 }}>
            <Avatar
              src={record.avatar_url || undefined}
              size={28}
              style={{ backgroundColor: record.color_code, flexShrink: 0 }}
            >
              {name?.charAt(0)?.toUpperCase()}
            </Avatar>
            <Text
              strong
              ellipsis={{ tooltip: name }}
              style={{ flex: 1, minWidth: 0 }}
            >
              {name}
            </Text>
          </Flex>
        ),
      },
      {
        title: t('utilColRole', { defaultValue: 'Role' }),
        dataIndex: 'role_name',
        key: 'role_name',
        width: 130,
        render: (value: string | null) =>
          value || t('utilEmptyValue', { defaultValue: '—' }),
      },
      {
        title: t('utilColCapacity', { defaultValue: 'Capacity' }),
        dataIndex: 'capacity_hours',
        key: 'capacity_hours',
        width: 110,
        align: 'right',
        sorter: (a, b) => a.capacity_hours - b.capacity_hours,
        render: (value: number) => fmtHours(value),
      },
      {
        title: t('utilColLogged', { defaultValue: 'Logged' }),
        dataIndex: 'logged_hours',
        key: 'logged_hours',
        width: 110,
        align: 'right',
        sorter: (a, b) => a.logged_hours - b.logged_hours,
        render: (value: number) => <Text strong>{fmtHours(value)}</Text>,
      },
      {
        title: t('utilColUtilization', { defaultValue: 'Utilization' }),
        dataIndex: 'utilization_pct',
        key: 'utilization_pct',
        width: 110,
        align: 'right',
        sorter: (a, b) => a.utilization_pct - b.utilization_pct,
        render: (pct: number) => (
          <Text style={{ color: utilizationPctColor(pct) }}>{pct}%</Text>
        ),
      },
      {
        title: t('utilColStatus', { defaultValue: 'Status' }),
        dataIndex: 'status',
        key: 'status',
        width: 120,
        render: (status: UtilizationStatus) => (
          <Tag color={statusTagColor(status)} style={statusTagStyles[status]}>
            {t(`utilStatus.${status}`, {
              defaultValue:
                status === 'over'
                  ? 'Overutilized'
                  : status === 'optimal'
                    ? 'Optimal'
                    : 'Underutilized',
            })}
          </Tag>
        ),
      },
    ],
    [statusTagStyles, t]
  );

  const borderedColumns = columns.map((column) => ({
    ...column,
    onCell: () => ({
      style: {
        borderInlineEnd: `1px solid ${token.colorBorder}`,
        borderBottom: `1px solid ${token.colorBorder}`,
      },
    }),
    onHeaderCell: () => ({
      style: {
        borderInlineEnd: `1px solid ${token.colorBorder}`,
        borderBottom: `1px solid ${token.colorBorder}`,
      },
    }),
  }));

  return (
    <Table<UtilizationMemberRow>
      className="advanced-report-table"
      bordered
      rowKey="team_member_id"
      columns={borderedColumns}
      dataSource={members}
      loading={loading}
      pagination={getClientTablePagination(20)}
      scroll={{ x: 800 }}
      size="middle"
    />
  );
};
