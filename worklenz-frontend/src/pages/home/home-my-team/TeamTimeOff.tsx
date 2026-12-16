import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import dayjs from 'dayjs';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Flex,
  Row,
  Segmented,
  Select,
  Statistic,
  Table,
  Tag,
  Typography,
  theme,
} from '@/shared/antd-imports';
import TablePagination from '@/components/TablePagination';
import type { TableProps } from 'antd';
import {
  TimeOffEntry,
  TimeOffStatus,
  useFetchTimeOffConflictsQuery,
  useFetchTimeOffQuery,
  useFetchWorkingCalendarQuery,
} from '@/api/schedule/scheduleApi';
import { teamMembersApiService } from '@/api/team-members/teamMembers.api.service';
import CustomAvatar from '@/components/CustomAvatar';
import TimeOffCalendar, {
  EditableTimeOffEntry,
  TimeOffCalendarMember,
} from '@/components/schedule/task-timeline/TimeOffCalendar';
import TimeOffStatusTag from './time-off/TimeOffStatusTag';
import RejectTimeOffModal from './time-off/RejectTimeOffModal';
import ResolveTasksDrawer from './time-off/ResolveTasksDrawer';
import CancelTimeOffModal from './time-off/CancelTimeOffModal';
import { useTimeOffRole } from '@/hooks/useTimeOffRole';
import { OrgCalendar, timeOffLengthInDays } from './time-off/timeOffLength';

type Period = 'upcoming' | 'past' | 'all';
type StatusFilter = TimeOffStatus | 'all';
type TimeOffType = NonNullable<TimeOffEntry['type']>;

const TYPE_COLORS: Record<TimeOffType, string> = {
  vacation: 'gold',
  sick: 'red',
  personal: 'geekblue',
  other: 'default',
};

// 'alb' is not a BCP 47 tag, so Intl needs the standard code for Albanian.
const INTL_LOCALES: Record<string, string> = { alb: 'sq', zh: 'zh-CN', zh_cn: 'zh-CN' };

const DATE_KEY = 'YYYY-MM-DD';

/** The list covers 30 days back and 180 days ahead; "Show older" moves the start back by 6 months. */
const DAYS_BACK = 30;
const DAYS_AHEAD = 180;
const OLDER_STEP_DAYS = 180;

// Dates arrive as YYYY-MM-DD strings, which compare correctly as plain text.
const overlaps = (entry: TimeOffEntry, from: string, to: string) =>
  entry.start_date <= to && entry.end_date >= from;

const statusOf = (entry: TimeOffEntry): TimeOffStatus => entry.status ?? 'approved';

// Capacity and the counts only ever use approved time off.
const countMembers = (entries: TimeOffEntry[], from: string, to: string) =>
  new Set(
    entries
      .filter(e => statusOf(e) === 'approved' && overlaps(e, from, to))
      .map(e => e.team_member_id)
  ).size;

/** Today's date, updated at local midnight so a page left open does not go stale. */
const useToday = () => {
  const [today, setToday] = useState(() => dayjs().format(DATE_KEY));

  useEffect(() => {
    const untilTomorrow = dayjs().add(1, 'day').startOf('day').diff(dayjs());
    // The extra second keeps an early-firing timer from landing before midnight.
    const timer = window.setTimeout(
      () => setToday(dayjs().format(DATE_KEY)),
      untilTomorrow + 1000
    );
    return () => window.clearTimeout(timer);
  }, [today]);

  return today;
};

const TeamTimeOff: React.FC = () => {
  const { t, i18n } = useTranslation('home');
  const { isApprover, ownMemberId, ownName, ownEmail } = useTimeOffRole();

  const [status, setStatus] = useState<StatusFilter>(isApprover ? 'pending' : 'all');
  const [period, setPeriod] = useState<Period>('upcoming');
  const [memberId, setMemberId] = useState<string>();
  const [type, setType] = useState<TimeOffType>();
  const [olderSteps, setOlderSteps] = useState(0);
  const { token } = theme.useToken();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [requestOpen, setRequestOpen] = useState(false);
  const [editing, setEditing] = useState<EditableTimeOffEntry | null>(null);
  // The drawer decides a pending request (approve) or changes the tasks of an approved one (resolve).
  const [resolving, setResolving] = useState<{ entry: Pick<TimeOffEntry, 'id' | 'member_name'>; mode: 'approve' | 'resolve' } | null>(null);
  const [rejecting, setRejecting] = useState<TimeOffEntry | null>(null);
  const [cancelling, setCancelling] = useState<TimeOffEntry | null>(null);
  const [allMembers, setAllMembers] = useState<TimeOffCalendarMember[]>([]);

  const today = useToday();
  const windowStart = dayjs(today)
    .subtract(DAYS_BACK + olderSteps * OLDER_STEP_DAYS, 'day')
    .format(DATE_KEY);
  const windowEnd = dayjs(today).add(DAYS_AHEAD, 'day').format(DATE_KEY);

  // The server limits the list to what the viewer may see: everyone for Owner and Admin, only
  // their own for everyone else (Team Leads included).
  const windowQuery = useFetchTimeOffQuery(
    { activeTeamOnly: true, status: 'all', startDate: windowStart, endDate: windowEnd },
    { refetchOnMountOrArgChange: true }
  );
  // Requests that still wait for a decision are listed whatever their date, so an old one is never lost.
  const pendingQuery = useFetchTimeOffQuery(
    { activeTeamOnly: true, status: 'pending' },
    { refetchOnMountOrArgChange: true }
  );
  const { isLoading, isError } = windowQuery;
  const refetch = () => {
    void windowQuery.refetch();
    void pendingQuery.refetch();
  };

  const entries = useMemo(() => {
    const byId = new Map<string, TimeOffEntry>();
    for (const entry of [...(windowQuery.data?.body || []), ...(pendingQuery.data?.body || [])]) {
      byId.set(entry.id, entry);
    }
    return Array.from(byId.values());
  }, [windowQuery.data, pendingQuery.data]);

  // Approved leave with tasks that still need a decision (Owner/Admin).
  const { data: conflictsData } = useFetchTimeOffConflictsQuery(undefined, { skip: !isApprover });
  const conflictCounts = useMemo(
    () => new Map((conflictsData?.body || []).map(conflict => [conflict.id, conflict.conflicting_tasks_count])),
    [conflictsData]
  );

  const { data: calendarData } = useFetchWorkingCalendarQuery({ startDate: windowStart, endDate: windowEnd });
  const calendar: OrgCalendar | null = useMemo(
    () =>
      calendarData?.body
        ? {
            from: windowStart,
            to: windowEnd,
            workingDays: calendarData.body.working_days,
            holidays: calendarData.body.holidays,
          }
        : null,
    [calendarData, windowStart, windowEnd]
  );

  const dateFormatter = useMemo(() => {
    const language = i18n.language || 'en';
    return new Intl.DateTimeFormat(INTL_LOCALES[language] || language, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }, [i18n.language]);

  const formatDate = (value: string) => dateFormatter.format(dayjs(value).toDate());

  const typeLabels: Record<TimeOffType, string> = {
    vacation: t('myTeam.timeOff.typeVacation', { defaultValue: 'Vacation' }),
    sick: t('myTeam.timeOff.typeSick', { defaultValue: 'Sick' }),
    personal: t('myTeam.timeOff.typePersonal', { defaultValue: 'Personal' }),
    other: t('myTeam.timeOff.typeOther', { defaultValue: 'Other' }),
  };

  const memberOptions = useMemo(() => {
    const members = new Map(entries.map(e => [e.team_member_id, e.member_name]));
    return Array.from(members, ([value, label]) => ({ value, label })).sort((a, b) =>
      a.label.localeCompare(b.label)
    );
  }, [entries]);

  // Member and type filters apply to both the counts and the table. Status and period apply only
  // to the table, because each count has its own date range and uses approved time off only.
  const matchingEntries = useMemo(
    () =>
      entries.filter(
        e => (!memberId || e.team_member_id === memberId) && (!type || e.type === type)
      ),
    [entries, memberId, type]
  );

  const pendingEntries = useMemo(
    () => matchingEntries.filter(e => statusOf(e) === 'pending'),
    [matchingEntries]
  );
  const overdueCount = pendingEntries.filter(e => e.is_overdue).length;

  const visibleEntries = useMemo(() => {
    const filtered = matchingEntries.filter(e => {
      if (status !== 'all' && statusOf(e) !== status) return false;
      // A request that waits for a decision is shown whatever its date.
      if (status === 'pending') return true;
      if (period === 'upcoming') return e.end_date >= today;
      if (period === 'past') return e.end_date < today;
      return true;
    });

    // Upcoming reads soonest first; history reads newest first.
    const soonestFirst = period === 'upcoming' || status === 'pending';
    return filtered.sort((a, b) =>
      soonestFirst ? a.start_date.localeCompare(b.start_date) : b.start_date.localeCompare(a.start_date)
    );
  }, [matchingEntries, status, period, today]);

  const daysFromToday = (days: number) => dayjs(today).add(days, 'day').format(DATE_KEY);

  const stats = [
    ...(isApprover
      ? [
          {
            key: 'pending',
            title: t('myTeam.timeOff.pendingRequests', { defaultValue: 'Pending requests' }),
            value: pendingEntries.length,
            note: overdueCount
              ? t('myTeam.timeOff.overdueCount', {
                  count: overdueCount,
                  defaultValue: '{{count}} overdue',
                })
              : undefined,
          },
        ]
      : []),
    {
      key: 'today',
      title: t('myTeam.timeOff.offToday', { defaultValue: 'Off today' }),
      value: countMembers(matchingEntries, today, today),
    },
    {
      key: 'week',
      title: t('myTeam.timeOff.offNext7Days', { defaultValue: 'Off in the next 7 days' }),
      value: countMembers(matchingEntries, today, daysFromToday(6)),
    },
    {
      key: 'month',
      title: t('myTeam.timeOff.offNext30Days', { defaultValue: 'Off in the next 30 days' }),
      value: countMembers(matchingEntries, today, daysFromToday(29)),
    },
  ];

  const openRequest = async () => {
    // Owner and Admin can add time off for anyone, so they need the member list.
    if (isApprover && !allMembers.length) {
      try {
        const res = await teamMembersApiService.getAll();
        setAllMembers(
          (res.body || [])
            .filter(member => member.id && member.name)
            .map(member => ({ id: member.id as string, name: member.name as string, email: member.email }))
        );
      } catch {
        /* the form still opens; the picker is then limited to the people on the list */
      }
    }
    setEditing(null);
    setRequestOpen(true);
  };

  const closeForm = () => {
    setRequestOpen(false);
    setEditing(null);
    refetch();
  };

  const toEditable = (entry: TimeOffEntry): EditableTimeOffEntry => ({
    id: entry.id,
    team_member_id: entry.team_member_id,
    start_date: entry.start_date,
    end_date: entry.end_date,
    reason: entry.reason,
    is_full_day: entry.is_full_day,
    hours_off: entry.hours_off,
    timezone: entry.timezone,
    type: entry.type,
  });

  const isOwnPending = (entry: TimeOffEntry) =>
    statusOf(entry) === 'pending' && !!ownMemberId && entry.team_member_id === ownMemberId;

  const renderActions = (entry: TimeOffEntry) => {
    const state = statusOf(entry);
    const canEdit = (isApprover && (state === 'pending' || state === 'approved')) || isOwnPending(entry);
    const canCancel = canEdit;
    return (
      <Flex gap={4} wrap="wrap">
        {isApprover && state === 'pending' && (
          <>
            <Button size="small" type="primary" onClick={() => setResolving({ entry, mode: 'approve' })}>
              {t('myTeam.timeOff.approve', { defaultValue: 'Approve' })}
            </Button>
            <Button size="small" danger onClick={() => setRejecting(entry)}>
              {t('myTeam.timeOff.reject', { defaultValue: 'Reject' })}
            </Button>
          </>
        )}
        {isApprover && state === 'approved' && (conflictCounts.get(entry.id) ?? 0) > 0 && (
          <Button size="small" type="primary" ghost onClick={() => setResolving({ entry, mode: 'resolve' })}>
            {t('myTeam.timeOff.resolveConflicts', {
              count: conflictCounts.get(entry.id),
              defaultValue: 'Resolve {{count}} conflicts',
            })}
          </Button>
        )}
        {canEdit && (
          <Button size="small" onClick={() => setEditing(toEditable(entry))}>
            {t('myTeam.timeOff.edit', { defaultValue: 'Edit' })}
          </Button>
        )}
        {canCancel && (
          <Button size="small" onClick={() => setCancelling(entry)}>
            {t('myTeam.timeOff.cancel', { defaultValue: 'Cancel' })}
          </Button>
        )}
      </Flex>
    );
  };

  // Back to the first page whenever the filters change the list.
  useEffect(() => {
    setPage(1);
  }, [status, period, memberId, type, olderSteps]);
  const pagedEntries = visibleEntries.slice((page - 1) * pageSize, page * pageSize);

  const baseColumns: TableProps<TimeOffEntry>['columns'] = [
    {
      title: t('myTeam.columnMember', { defaultValue: 'Member' }),
      key: 'member',
      render: (_, entry) => (
        <Flex align="center" gap={8}>
          <CustomAvatar
            avatarName={entry.member_name || entry.member_email}
            avatarUrl={entry.member_avatar || undefined}
            size={28}
          />
          <Typography.Text strong>{entry.member_name || entry.member_email}</Typography.Text>
        </Flex>
      ),
    },
    {
      title: t('myTeam.timeOff.columnType', { defaultValue: 'Type' }),
      key: 'type',
      render: (_, entry) =>
        entry.type ? <Tag color={TYPE_COLORS[entry.type]}>{typeLabels[entry.type]}</Tag> : '—',
    },
    {
      title: t('myTeam.timeOff.columnDates', { defaultValue: 'Dates' }),
      key: 'dates',
      render: (_, entry) => (
        <Flex align="center" gap={8} wrap="wrap">
          <span>
            {entry.start_date === entry.end_date
              ? formatDate(entry.start_date)
              : `${formatDate(entry.start_date)} – ${formatDate(entry.end_date)}`}
          </span>
          {statusOf(entry) === 'approved' && overlaps(entry, today, today) && (
            <Tag color="green">{t('myTeam.timeOff.today', { defaultValue: 'Today' })}</Tag>
          )}
        </Flex>
      ),
    },
    {
      title: t('myTeam.timeOff.columnDuration', { defaultValue: 'Duration' }),
      key: 'duration',
      render: (_, entry) => {
        if (!entry.is_full_day && entry.hours_off) {
          const hours = Number(entry.hours_off);
          return entry.start_date === entry.end_date
            ? t('myTeam.timeOff.hours', { count: hours, defaultValue: '{{count}} hours' })
            : t('myTeam.timeOff.hoursPerDay', {
                count: hours,
                defaultValue: '{{count}} hours per day',
              });
        }
        // Weekends and holidays do not count toward the length.
        const days = timeOffLengthInDays(entry.start_date, entry.end_date, calendar);
        return t('myTeam.timeOff.days', { count: days, defaultValue: '{{count}} days' });
      },
    },
    {
      title: t('myTeam.timeOff.columnStatus', { defaultValue: 'Status' }),
      key: 'status',
      render: (_, entry) => (
        <Flex vertical gap={4}>
          <TimeOffStatusTag status={statusOf(entry)} overdue={entry.is_overdue} />
          {entry.decision_note && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              “{entry.decision_note}”
            </Typography.Text>
          )}
        </Flex>
      ),
    },
    {
      title: t('myTeam.timeOff.columnReason', { defaultValue: 'Reason' }),
      key: 'reason',
      render: (_, entry) => entry.reason || '—',
    },
    {
      title: t('myTeam.timeOff.columnActions', { defaultValue: 'Actions' }),
      key: 'actions',
      render: (_, entry) => renderActions(entry),
    },
  ];

  // Same look as the Members table: grey small header, 13px text, 10px 16px cells.
  const columns: TableProps<TimeOffEntry>['columns'] = (baseColumns ?? []).map(column => ({
    ...column,
    onHeaderCell: () => ({
      style: {
        padding: '10px 16px',
        fontWeight: 600,
        fontSize: 12,
        whiteSpace: 'nowrap',
        color: token.colorTextSecondary,
        background: token.colorFillTertiary,
      },
    }),
    onCell: () => ({ style: { padding: '10px 16px', whiteSpace: 'nowrap', fontSize: 13 } }),
  }));

  if (isError) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('myTeam.timeOff.loadError', { defaultValue: 'Could not load time off.' })}
        action={
          <Button size="small" onClick={refetch}>
            {t('myTeam.timeOff.retry', { defaultValue: 'Retry' })}
          </Button>
        }
      />
    );
  }

  const formMembers: TimeOffCalendarMember[] = isApprover
    ? allMembers
    : ownMemberId
      ? [{ id: ownMemberId, name: ownName, email: ownEmail }]
      : [];
  const editingMember = editing
    ? [
        {
          id: editing.team_member_id,
          name: entries.find(e => e.id === editing.id)?.member_name || '',
        },
      ]
    : formMembers;

  return (
    <Flex vertical gap={16}>
      <Flex justify="flex-end">
        <Button type="primary" onClick={() => void openRequest()}>
          {isApprover
            ? t('myTeam.timeOff.addTimeOff', { defaultValue: 'Add time off' })
            : t('myTeam.timeOff.requestTimeOff', { defaultValue: 'Request time off' })}
        </Button>
      </Flex>

      <Row gutter={[16, 16]}>
        {stats.map(stat => (
          <Col key={stat.key} xs={24} sm={isApprover ? 6 : 8}>
            <Card size="small">
              <Statistic title={stat.title} value={stat.value} loading={isLoading} />
              {'note' in stat && stat.note && (
                <Typography.Text type="danger" style={{ fontSize: 12 }}>
                  {stat.note}
                </Typography.Text>
              )}
            </Card>
          </Col>
        ))}
      </Row>

      <Flex gap={8} wrap="wrap" justify="space-between">
        <Flex gap={8} wrap="wrap">
          <Segmented<StatusFilter>
            value={status}
            onChange={setStatus}
            options={[
              {
                value: 'pending',
                label: t('myTeam.timeOff.statusPendingCount', {
                  count: pendingEntries.length,
                  defaultValue: 'Pending ({{count}})',
                }),
              },
              { value: 'approved', label: t('myTeam.timeOff.statusApproved', { defaultValue: 'Approved' }) },
              { value: 'rejected', label: t('myTeam.timeOff.statusRejected', { defaultValue: 'Rejected' }) },
              { value: 'cancelled', label: t('myTeam.timeOff.statusCancelled', { defaultValue: 'Cancelled' }) },
              { value: 'all', label: t('myTeam.timeOff.periodAll', { defaultValue: 'All' }) },
            ]}
          />
          <Segmented<Period>
            value={period}
            onChange={setPeriod}
            disabled={status === 'pending'}
            options={[
              {
                value: 'upcoming',
                label: t('myTeam.timeOff.periodUpcoming', { defaultValue: 'Upcoming' }),
              },
              { value: 'past', label: t('myTeam.timeOff.periodPast', { defaultValue: 'Past' }) },
              { value: 'all', label: t('myTeam.timeOff.periodAll', { defaultValue: 'All' }) },
            ]}
          />
        </Flex>
        <Flex gap={8} wrap="wrap">
          {isApprover && (
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              style={{ width: 200 }}
              value={memberId}
              onChange={setMemberId}
              options={memberOptions}
              placeholder={t('myTeam.timeOff.allMembers', { defaultValue: 'All members' })}
              aria-label={t('myTeam.columnMember', { defaultValue: 'Member' })}
            />
          )}
          <Select<TimeOffType>
            allowClear
            style={{ width: 160 }}
            value={type}
            onChange={setType}
            options={(Object.keys(TYPE_COLORS) as TimeOffType[]).map(value => ({
              value,
              label: typeLabels[value],
            }))}
            placeholder={t('myTeam.timeOff.allTypes', { defaultValue: 'All types' })}
            aria-label={t('myTeam.timeOff.columnType', { defaultValue: 'Type' })}
          />
        </Flex>
      </Flex>

      <Card
        styles={{ body: { padding: 0 } }}
        style={{
          borderRadius: token.borderRadiusLG,
          border: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgContainer,
        }}
      >
        <Table<TimeOffEntry>
          rowKey="id"
          columns={columns}
          dataSource={pagedEntries}
          loading={isLoading}
          scroll={{ x: 'max-content' }}
          pagination={false}
          locale={{
            emptyText: isLoading ? null : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('myTeam.timeOff.empty', { defaultValue: 'No time off to show' })}
              />
            ),
          }}
        />
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '10px 16px',
            borderTop: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <TablePagination
            navigationLabel={t('common:paginationNavigation')}
            firstPageLabel={t('common:firstPage')}
            previousPageLabel={t('common:previousPage')}
            nextPageLabel={t('common:nextPage')}
            lastPageLabel={t('common:lastPage')}
            renderDefaultSummary={(range, total) => t('common:paginationSummary', { range, total })}
            page={page}
            pageSize={pageSize}
            total={visibleEntries.length}
            rowsPerPageLabel={t('myTeam.rowsPerPage', { defaultValue: 'Rows per page' })}
            variant="dropdown"
            onPageChange={(nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            }}
            renderSummary={(range, count) => `${range} of ${count}`}
          />
        </div>
      </Card>

      {period !== 'upcoming' && status !== 'pending' && (
        <Flex justify="center">
          <Button type="link" onClick={() => setOlderSteps(steps => steps + 1)}>
            {t('myTeam.timeOff.showOlder', { defaultValue: 'Show older' })}
          </Button>
        </Flex>
      )}

      <TimeOffCalendar
        members={editingMember}
        visible={requestOpen || !!editing}
        onClose={closeForm}
        preselectedMemberId={!isApprover ? ownMemberId : null}
        initialEditingEntry={editing}
        showEntriesTable={false}
        onSaved={(saved, kind) => {
          // Time off an Owner/Admin adds for themselves is approved at once: if it collides with
          // tasks, go straight to deciding them (Q14).
          if (kind === 'created' && saved.status === 'approved' && (saved.conflicting_tasks_count ?? 0) > 0) {
            setResolving({
              entry: { id: saved.id, member_name: entries.find(e => e.team_member_id === saved.team_member_id)?.member_name ?? '' },
              mode: 'resolve',
            });
          }
        }}
      />
      <ResolveTasksDrawer
        entry={resolving?.entry ?? null}
        mode={resolving?.mode ?? 'approve'}
        onClose={() => setResolving(null)}
      />
      <RejectTimeOffModal entry={rejecting} onClose={() => setRejecting(null)} />
      <CancelTimeOffModal entry={cancelling} isApprover={isApprover} onClose={() => setCancelling(null)} />
    </Flex>
  );
};

export default TeamTimeOff;
