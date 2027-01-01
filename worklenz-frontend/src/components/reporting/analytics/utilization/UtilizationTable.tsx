import React, { useMemo } from 'react';
import { Avatar, Flex, Table, Tag, Typography } from '@/shared/antd-imports';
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
              size={24}
              style={{ backgroundColor: record.color_code, flexShrink: 0 }}
            >
              {name?.charAt(0)?.toUpperCase()}
            </Avatar>
            <Text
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
        render: (value: number) => fmtHours(value),
      },
      {
        title: t('utilColUtilization', { defaultValue: 'Utilization' }),
        dataIndex: 'utilization_pct',
        key: 'utilization_pct',
        width: 110,
        align: 'right',
        sorter: (a, b) => a.utilization_pct - b.utilization_pct,
        render: (pct: number) => (
          <Text style={{ color: utilizationPctColor(pct) || undefined }}>{pct}%</Text>
        ),
      },
      {
        title: t('utilColStatus', { defaultValue: 'Status' }),
        dataIndex: 'status',
        key: 'status',
        width: 120,
        render: (status: UtilizationStatus) => (
          <Tag color={statusTagColor(status)}>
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
    [t]
  );


  return (
    <Table<UtilizationMemberRow>
      className="advanced-report-table"
      rowKey="team_member_id"
      columns={columns}
      dataSource={members}
      loading={loading}
      pagination={getClientTablePagination(20)}
      scroll={{ x: 800 }}
      size="middle"
    />
  );
};
