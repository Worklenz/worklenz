import { useTranslation } from 'react-i18next';
import { Button, Flex, Select, Typography, message, theme } from '@/shared/antd-imports';
import { useGetPortalStaffQuery } from '@/api/client-portal/portal-access-api';
import { useSetAccountOwnerMutation } from '@/api/client-portal/portal-board-api';
import { getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { HUB_NS } from './hub-helpers';
import type { BoardRowQuery } from './types';

interface AccountOwnerPickerProps {
  organizationId: string;
  boardQuery: BoardRowQuery;
}

/** The team member who looks after this client. Owners and Admins pick or clear it; saves at once. */
export const AccountOwnerPicker = ({ organizationId, boardQuery }: AccountOwnerPickerProps) => {
  const { t } = useTranslation(HUB_NS);
  const { token } = theme.useToken();
  const isAdmin = useIsPortalAdmin();
  const staffQuery = useGetPortalStaffQuery(undefined, { skip: !isAdmin });
  const [setOwner, { isLoading: isSaving }] = useSetAccountOwnerMutation();
  const row = boardQuery.currentData?.body;
  const owner = row?.account_owner;
  const label = t('owner.label', { defaultValue: 'Account owner' });

  const options = (staffQuery.data?.body ?? [])
    // The board row knows best whether the owner is still active, so it supplies the owner's option.
    .filter(member => member.id !== owner?.team_member_id)
    .map(member => ({ value: member.id, label: decodeHtmlEntities(member.name) }));
  if (owner) {
    const name = decodeHtmlEntities(owner.name);
    options.unshift({
      value: owner.team_member_id,
      label:
        owner.is_active === false
          ? t('owner.inactiveName', { name, defaultValue: '{{name}} (inactive)' })
          : name,
    });
  }

  const save = async (teamMemberId: string | null) => {
    try {
      await setOwner({ organizationId, team_member_id: teamMemberId }).unwrap();
      message.success(t('owner.saved', { defaultValue: 'Account owner updated.' }));
    } catch (error) {
      message.error(
        getPortalErrorMessage(
          error,
          t('owner.failed', { defaultValue: 'The account owner could not be changed.' })
        )
      );
    }
  };

  const failed = (boardQuery.isError && !row) || staffQuery.isError;

  return (
    <Flex align="center" gap={8} wrap="wrap" style={{ fontSize: 12.5 }}>
      <span style={{ color: token.colorTextSecondary }}>{label}:</span>
      {failed ? (
        <>
          <Typography.Text type="danger" style={{ fontSize: 12.5 }}>
            {t('owner.loadFailed', { defaultValue: 'Could not be loaded.' })}
          </Typography.Text>
          <Button
            type="link"
            size="small"
            onClick={() => {
              if (boardQuery.isError) boardQuery.refetch();
              if (staffQuery.isError) void staffQuery.refetch();
            }}
          >
            {t('retry', { defaultValue: 'Retry' })}
          </Button>
        </>
      ) : !isAdmin ? (
        <span>
          {options[0]?.label ?? (row ? t('owner.none', { defaultValue: 'Not assigned' }) : '…')}
        </span>
      ) : (
        <Select<string>
          size="small"
          style={{ minWidth: 180 }}
          aria-label={label}
          showSearch
          allowClear
          optionFilterProp="label"
          loading={!row || staffQuery.isLoading || isSaving}
          disabled={!row || isSaving}
          value={owner?.team_member_id}
          options={options}
          placeholder={t('owner.none', { defaultValue: 'Not assigned' })}
          onChange={value => void save(value ?? null)}
        />
      )}
    </Flex>
  );
};
