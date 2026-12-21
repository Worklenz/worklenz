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
} from '@/shared/antd-imports';
import type { TableProps } from 'antd';
import { TimeOffEntry, useFetchTimeOffQuery } from '@/api/schedule/scheduleApi';
import CustomAvatar from '@/components/CustomAvatar';

type Period = 'upcoming' | 'past' | 'all';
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

// Dates arrive as YYYY-MM-DD strings, which compare correctly as plain text.
const overlaps = (entry: TimeOffEntry, from: string, to: string) =>
  entry.start_date <= to && entry.end_date >= from;

const countMembers = (entries: TimeOffEntry[], from: string, to: string) =>
  new Set(entries.filter(e => overlaps(e, from, to)).map(e => e.team_member_id)).size;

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
  const [period, setPeriod] = useState<Period>('upcoming');
  const [memberId, setMemberId] = useState<string>();
  const [type, setType] = useState<TimeOffType>();

  // The server limits the list to what the viewer may see: everyone in the team for
  // owners and admins, and their own reports for team leads.
  const { data, isLoading, isError, refetch } = useFetchTimeOffQuery(
    { activeTeamOnly: true },
    { refetchOnMountOrArgChange: true }
  );

  const entries = useMemo(() => data?.body || [], [data]);
  const today = useToday();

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

  // Member and type filters apply to both the counts and the table. The period filter
  // applies only to the table, because each count has its own date range.
  const matchingEntries = useMemo(
    () =>
      entries.filter(
        e => (!memberId || e.team_member_id === memberId) && (!type || e.type === type)
      ),
    [entries, memberId, type]
  );

  const visibleEntries = useMemo(() => {
    const filtered = matchingEntries.filter(e => {
      if (period === 'upcoming') return e.end_date >= today;
      if (period === 'past') return e.end_date < today;
      return true;
    });

    // Upcoming reads soonest first; history reads newest first.
    return filtered.sort((a, b) =>
      period === 'upcoming'
        ? a.start_date.localeCompare(b.start_date)
        : b.start_date.localeCompare(a.start_date)
    );
  }, [matchingEntries, period, today]);

  const daysFromToday = (days: number) => dayjs(today).add(days, 'day').format(DATE_KEY);

  const stats = [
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

  const columns: TableProps<TimeOffEntry>['columns'] = [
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
          {overlaps(entry, today, today) && (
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
        const days = dayjs(entry.end_date).diff(dayjs(entry.start_date), 'day') + 1;
        return t('myTeam.timeOff.days', { count: days, defaultValue: '{{count}} days' });
      },
    },
    {
      title: t('myTeam.timeOff.columnReason', { defaultValue: 'Reason' }),
      key: 'reason',
      render: (_, entry) => entry.reason || '—',
    },
  ];

  if (isError) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('myTeam.timeOff.loadError', { defaultValue: 'Could not load time off.' })}
        action={
          <Button size="small" onClick={() => void refetch()}>
            {t('myTeam.timeOff.retry', { defaultValue: 'Retry' })}
          </Button>
        }
      />
    );
  }

  return (
    <Flex vertical gap={16}>
      <Row gutter={[16, 16]}>
        {stats.map(stat => (
          <Col key={stat.key} xs={24} sm={8}>
            <Card size="small">
              <Statistic title={stat.title} value={stat.value} loading={isLoading} />
            </Card>
          </Col>
        ))}
      </Row>

      <Flex gap={8} wrap="wrap" justify="space-between">
        <Segmented<Period>
          value={period}
          onChange={setPeriod}
          options={[
            {
              value: 'upcoming',
              label: t('myTeam.timeOff.periodUpcoming', { defaultValue: 'Upcoming' }),
            },
            { value: 'past', label: t('myTeam.timeOff.periodPast', { defaultValue: 'Past' }) },
            { value: 'all', label: t('myTeam.timeOff.periodAll', { defaultValue: 'All' }) },
          ]}
        />
        <Flex gap={8} wrap="wrap">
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

      <Card styles={{ body: { padding: 0 } }}>
        <Table<TimeOffEntry>
          rowKey="id"
          columns={columns}
          dataSource={visibleEntries}
          loading={isLoading}
          scroll={{ x: 'max-content' }}
          pagination={{ defaultPageSize: 10, hideOnSinglePage: true }}
          locale={{
            emptyText: isLoading ? null : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('myTeam.timeOff.empty', { defaultValue: 'No time off to show' })}
              />
            ),
          }}
        />
      </Card>
    </Flex>
  );
};

export default TeamTimeOff;
