import { useState } from 'react';
import {
  Alert,
  Avatar,
  Button,
  Card,
  Empty,
  Skeleton,
  Table,
  Typography,
} from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import {
  useAddApproverMutation,
  useGetApproversQuery,
  useRemoveApproverMutation,
} from '@/api/timesheets/timesheets.api';
import type { IApproverMember } from '@/types/timesheets/timesheets.types';
import { ApproverChips, personName } from './ApproverChips';

const ERRORS: Record<string, string> = {
  MAX_OPTIONAL_APPROVERS: 'This member already has the most optional approvers allowed.',
  APPROVER_NOT_ELIGIBLE: 'This person cannot be an approver for this member.',
  NOT_APPROVER_MANAGER: "You can no longer manage this member's approvers.",
};

/** Optional approvers of the members the person manages. A change applies at once. */
export const ApproversTab = () => {
  const { t } = useTranslation('timesheets');
  const { data, isLoading, isFetching, isError, refetch } = useGetApproversQuery(undefined, {
    refetchOnMountOrArgChange: 30,
  });
  const [add, adding] = useAddApproverMutation();
  const [remove, removing] = useRemoveApproverMutation();
  const [failure, setFailure] = useState<{ name: string; code: string } | null>(null);
  const busy = adding.isLoading || removing.isLoading || isFetching;

  const run = async (name: string, action: () => Promise<unknown>) => {
    setFailure(null);
    try {
      await action();
    } catch (error) {
      const code = (error as { data?: { body?: { code?: string } } })?.data?.body?.code;
      setFailure({ name, code: code && ERRORS[code] ? code : 'generic' });
    }
  };

  if (isLoading) {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label={t('approvers.loading', { defaultValue: 'Loading approvers' })}
      >
        <Skeleton active paragraph={{ rows: 4 }} />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('approvers.loadError', { defaultValue: 'Could not load approvers' })}
        description={t('myWeek.errorBody', {
          defaultValue: 'Check your connection and try again.',
        })}
        action={
          <Button size="small" onClick={() => refetch()}>
            {t('common.retry', { defaultValue: 'Try again' })}
          </Button>
        }
      />
    );
  }

  const title = t('approvers.title', { defaultValue: 'Who approves whose timesheet' });

  return (
    <div className="flex flex-col gap-4">
      {failure && (
        <Alert
          type="error"
          showIcon
          closable
          onClose={() => setFailure(null)}
          message={`${failure.name}: ${t(`approvers.errors.${failure.code}`, {
            defaultValue: ERRORS[failure.code] ?? 'Something went wrong. Try again.',
          })}`}
        />
      )}
      <Card size="small">
        <Typography.Text strong>{title}</Typography.Text>
        <Typography.Paragraph type="secondary">
          {t('approvers.help', {
            max: data.max,
            defaultValue:
              'Team Leads are mandatory approvers for the people who report to them. Add up to {{max}} optional approvers per member to cover leave or large teams. The first approver to decide wins.',
          })}
        </Typography.Paragraph>
        {data.members.length === 0 ? (
          <Empty
            description={t('approvers.empty', {
              defaultValue: 'There are no members for you to manage.',
            })}
          />
        ) : (
          <Table<IApproverMember>
            size="small"
            rowKey={member => member.user.id}
            dataSource={data.members}
            pagination={false}
            aria-label={title}
            columns={[
              {
                key: 'member',
                title: t('approvers.member', { defaultValue: 'Member' }),
                render: (_, member) => (
                  <span className="inline-flex items-center gap-2">
                    <Avatar size="small" src={member.user.avatarUrl} alt="">
                      {personName(member.user).charAt(0)}
                    </Avatar>
                    {personName(member.user)}
                  </span>
                ),
              },
              {
                key: 'approvers',
                title: t('approvers.approvers', { defaultValue: 'Approvers' }),
                render: (_, member) => (
                  <ApproverChips
                    member={member}
                    max={data.max}
                    people={data.people}
                    busy={busy}
                    onAdd={approver =>
                      run(personName(member.user), () =>
                        add({ userId: member.user.id, approverUserId: approver.id }).unwrap()
                      )
                    }
                    onRemove={approver =>
                      run(personName(member.user), () =>
                        remove({ userId: member.user.id, approverUserId: approver.id }).unwrap()
                      )
                    }
                  />
                ),
              },
            ]}
          />
        )}
      </Card>
    </div>
  );
};
