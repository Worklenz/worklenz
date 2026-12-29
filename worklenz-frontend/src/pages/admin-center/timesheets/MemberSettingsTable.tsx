import { useRef, useState } from 'react';
import {
  Alert,
  Avatar,
  Card,
  Input,
  InputNumber,
  Switch,
  Table,
  Typography,
} from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import {
  useGetMemberSettingsQuery,
  useUpdateMemberSettingsMutation,
} from '@/api/timesheets/timesheets.api';
import { useTimesheetRole } from '@/features/timesheets/useTimesheetRole';
import type { IMemberSetting, IMemberSettingUpdate } from '@/types/timesheets/timesheets.types';

const PAGE_SIZE = 10;

const NO_TIMESHEET_HINTS = {
  disabled: 'You have no timesheet: timesheets are off for this workspace.',
  exempt: 'You have no timesheet: you are exempt.',
  guest: 'You have no timesheet: you are a guest in every team.',
  no_organization: 'You have no timesheet: your account is not in a workspace.',
};

/** Saves on blur or Enter, and only a changed value. */
const HoursInput = ({
  member,
  placeholder,
  label,
  disabled,
  onSave,
}: {
  member: IMemberSetting;
  placeholder: string;
  label: string;
  disabled: boolean;
  /** False when the server refused. */
  onSave: (hours: number | null) => Promise<boolean>;
}) => {
  const [value, setValue] = useState(member.weeklyHoursOverride);
  // Enter and then leaving the field must save once.
  const sent = useRef(member.weeklyHoursOverride);
  const commit = async () => {
    if (value === sent.current) return;
    sent.current = value;
    // A refused value can be sent again.
    if (!(await onSave(value))) sent.current = member.weeklyHoursOverride;
  };
  return (
    <InputNumber
      aria-label={label}
      min={0.5}
      max={168}
      disabled={disabled}
      value={value}
      placeholder={placeholder}
      onChange={setValue}
      onBlur={commit}
      onPressEnter={commit}
    />
  );
};

/** Per-member weekly hours and exemption. Each change applies at once. */
export const MemberSettingsTable = ({ defaultHours }: { defaultHours: number }) => {
  const { t } = useTranslation('timesheets');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const { data, isFetching, isError } = useGetMemberSettingsQuery({
    search,
    page,
    pageSize: PAGE_SIZE,
  });
  const [update, updating] = useUpdateMemberSettingsMutation();
  const [failed, setFailed] = useState<string | null>(null);
  // The viewer's own reason. Only Owners and Admins reach this table.
  const { noTimesheetReason } = useTimesheetRole();

  const save = async (member: IMemberSetting, change: Omit<IMemberSettingUpdate, 'userId'>) => {
    setFailed(null);
    try {
      await update({ userId: member.userId, ...change }).unwrap();
      return true;
    } catch {
      setFailed(member.name ?? '—');
      return false;
    }
  };

  const title = t('settings.members.title', { defaultValue: 'Members' });

  return (
    <Card>
      <Typography.Title level={5} style={{ margin: 0 }}>
        {title}
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        {t('settings.members.help', {
          defaultValue: 'Give a member their own weekly hours, or exempt them from timesheets.',
        })}
      </Typography.Paragraph>
      {noTimesheetReason && (
        <Alert
          type="info"
          showIcon
          className="mb-3"
          message={t(`settings.members.noTimesheet.${noTimesheetReason}`, {
            defaultValue: NO_TIMESHEET_HINTS[noTimesheetReason],
          })}
        />
      )}
      {(failed || isError) && (
        <Alert
          type="error"
          showIcon
          className="mb-3"
          message={
            failed
              ? t('settings.members.saveError', {
                  name: failed,
                  defaultValue: 'Could not save {{name}}.',
                })
              : t('settings.members.loadError', { defaultValue: 'Could not load members' })
          }
        />
      )}
      <Input.Search
        allowClear
        className="mb-3 max-w-xs"
        aria-label={t('settings.members.search', { defaultValue: 'Search members' })}
        placeholder={t('settings.members.search', { defaultValue: 'Search members' })}
        onSearch={value => {
          setSearch(value.trim());
          setPage(1);
        }}
      />
      <Table<IMemberSetting>
        size="small"
        aria-label={title}
        rowKey="userId"
        loading={isFetching}
        dataSource={data?.members ?? []}
        scroll={{ x: true }}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total: data?.total ?? 0,
          onChange: setPage,
          hideOnSinglePage: true,
          showSizeChanger: false,
        }}
        columns={[
          {
            key: 'member',
            title: t('settings.members.member', { defaultValue: 'Member' }),
            render: (_, member) => (
              <span className="inline-flex items-center gap-2">
                <Avatar size="small" src={member.avatarUrl} alt="">
                  {(member.name ?? '—').charAt(0)}
                </Avatar>
                <span>
                  {member.name ?? '—'}
                  <Typography.Text type="secondary" className="block">
                    {member.email}
                  </Typography.Text>
                </span>
              </span>
            ),
          },
          {
            key: 'hours',
            title: t('settings.members.hours', { defaultValue: 'Weekly hours' }),
            render: (_, member) => (
              <HoursInput
                key={`${member.userId}:${member.weeklyHoursOverride}`}
                member={member}
                placeholder={String(defaultHours)}
                label={t('settings.members.hoursFor', {
                  name: member.name ?? '—',
                  defaultValue: 'Weekly hours for {{name}}',
                })}
                disabled={updating.isLoading}
                onSave={weeklyHoursOverride => save(member, { weeklyHoursOverride })}
              />
            ),
          },
          {
            key: 'exempt',
            title: t('settings.members.exempt', { defaultValue: 'Exempt' }),
            render: (_, member) => (
              <Switch
                aria-label={t('settings.members.exemptFor', {
                  name: member.name ?? '—',
                  defaultValue: 'Exempt {{name}}',
                })}
                disabled={updating.isLoading}
                checked={member.exempt}
                onChange={exempt => save(member, { exempt })}
              />
            ),
          },
        ]}
      />
    </Card>
  );
};
