import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Progress,
  Table,
  Tag,
  Tooltip,
  Typography,
} from '@/shared/antd-imports';
import type { ColumnsType } from 'antd/es/table';
import TablePagination from '@/components/TablePagination';
import {
  financeOverviewApiService,
  IFinanceBudgetProject,
} from '@/api/finance-overview/finance-overview.api.service';
import { alertColor, burnColor, fmtMoney } from './finance-report-utils';
import { useFinanceReportFetch } from './useFinanceReportFetch';
import { ApprovedOnlyNotice } from '@/components/reporting/approved-only/ApprovedOnlyNotice';
import { useAppSelector } from '@/hooks/useAppSelector';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';

const { Text, Title } = Typography;

export const FinanceBudgetsPage = () => {
  const { t } = useTranslation('finance-reports');
  useDocumentTitle(t('budgets.pageTitle', { defaultValue: 'Budgets' }));

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const showAll = useAppSelector(state => state.approvedOnlyReducer.showAll);
  const { data, loading, error, approvedOnly, refetch } = useFinanceReportFetch(
    () => financeOverviewApiService.getBudgets(showAll),
    [showAll]
  );
  const projects: IFinanceBudgetProject[] = data?.projects ?? [];

  const paginatedProjects = useMemo(() => {
    const start = (page - 1) * pageSize;
    return projects.slice(start, start + pageSize);
  }, [projects, page, pageSize]);

  const columns: ColumnsType<IFinanceBudgetProject> = useMemo(
    () => [
      {
        title: t('budgets.table.project', { defaultValue: 'Project' }),
        dataIndex: 'name',
        key: 'name',
        render: (name: string, record) => {
          const decodedName = decodeHtmlEntities(name);
          return (
            <Flex align="center" gap={8} style={{ minWidth: 0 }}>
              <span
                style={{
                  display: 'inline-block',
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  backgroundColor: record.color_code || '#1890ff',
                  flexShrink: 0,
                }}
              />
              <Tooltip title={decodedName}>
                <Text ellipsis style={{ maxWidth: 220 }}>
                  {decodedName}
                </Text>
              </Tooltip>
            </Flex>
          );
        },
      },
      {
        title: t('budgets.table.budget', { defaultValue: 'Budget' }),
        dataIndex: 'budget',
        key: 'budget',
        render: (value: number, record) =>
          value > 0 ? (
            fmtMoney(value, record.currency)
          ) : (
            <Text type="secondary">{t('noBudgetSet', { defaultValue: 'No budget set' })}</Text>
          ),
      },
      {
        title: t('budgets.table.spent', { defaultValue: 'Spent' }),
        dataIndex: 'spent',
        key: 'spent',
        render: (value: number, record) => (
          <Text strong style={{ color: record.burn_pct > 85 ? '#ff4d4f' : undefined }}>
            {fmtMoney(value, record.currency)}
          </Text>
        ),
      },
      {
        title: t('budgets.table.remaining', { defaultValue: 'Remaining' }),
        dataIndex: 'remaining',
        key: 'remaining',
        render: (value: number, record) => (
          <Text strong style={{ color: value < 0 ? '#ff4d4f' : '#52c41a' }}>
            {fmtMoney(value, record.currency)}
          </Text>
        ),
      },
      {
        title: t('budgets.table.burnRate', { defaultValue: 'Burn Rate' }),
        key: 'burn',
        width: 180,
        render: (_: unknown, record) =>
          record.budget > 0 ? (
            <Flex align="center" gap={8}>
              <Progress
                percent={Math.min(record.burn_pct, 100)}
                showInfo={false}
                strokeColor={burnColor(record.burn_pct)}
                size="small"
                style={{ flex: 1, margin: 0 }}
              />
              <Text style={{ fontSize: 12, minWidth: 36 }}>{record.burn_pct}%</Text>
            </Flex>
          ) : (
            <Text type="secondary">{t('emptyValue', { defaultValue: '—' })}</Text>
          ),
      },
      {
        title: t('budgets.table.etc', { defaultValue: 'ETC' }),
        dataIndex: 'etc',
        key: 'etc',
        render: (value: number, record) => (
          <Text type="secondary">{fmtMoney(value, record.currency)}</Text>
        ),
      },
      {
        title: t('budgets.table.alert', { defaultValue: 'Alert' }),
        dataIndex: 'alert',
        key: 'alert',
        render: (alert: IFinanceBudgetProject['alert']) => (
          <Tag color={alertColor(alert)}>
            {t(`budgets.alert.${alert}`, { defaultValue: alert })}
          </Tag>
        ),
      },
    ],
    [t]
  );

  return (
    <Flex vertical gap={16}>
      <div>
        <Title level={4} style={{ margin: 0 }}>
          {t('budgets.pageTitle', { defaultValue: 'Budgets' })}
        </Title>
        <Text type="secondary" style={{ fontSize: 13, marginTop: 2, display: 'block' }}>
          {t('budgets.pageSubTitle', {
            defaultValue: 'Budget tracking and burn rate across all projects.',
          })}
        </Text>
      </div>

      <ApprovedOnlyNotice meta={approvedOnly} />

      {error && (
        <Alert
          type="error"
          showIcon
          message={t('loadError', { defaultValue: 'Could not load this report. Try again.' })}
          action={
            <Button size="small" onClick={refetch}>
              {t('retry', { defaultValue: 'Retry' })}
            </Button>
          }
        />
      )}

      <Card styles={{ body: { padding: 0 } }}>
        <Table<IFinanceBudgetProject>
          rowKey="id"
          columns={columns}
          dataSource={paginatedProjects}
          loading={loading}
          pagination={false}
          locale={{
            emptyText: (
              <Empty description={t('budgets.empty', { defaultValue: 'No projects to show yet.' })} />
            ),
          }}
          scroll={{ x: 900 }}
        />

        <TablePagination
          navigationLabel={t('common:paginationNavigation')}
          firstPageLabel={t('common:firstPage')}
          previousPageLabel={t('common:previousPage')}
          nextPageLabel={t('common:nextPage')}
          lastPageLabel={t('common:lastPage')}
          renderDefaultSummary={(range, total) => t('common:paginationSummary', { range, total })}
          page={page}
          pageSize={pageSize}
          total={projects.length}
          onPageChange={(nextPage, nextPageSize) => {
            setPage(nextPage);
            setPageSize(nextPageSize);
          }}
          rowsPerPageLabel={t('myTasksView.rowsPerPage', {
            defaultValue: 'Rows per page',
          })}
          variant="dropdown"
        />
      </Card>
    </Flex>
  );
};

export default FinanceBudgetsPage;
