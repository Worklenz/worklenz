import { useTranslation } from 'react-i18next';
import { Checkbox, Flex, Radio, Select, Typography, theme } from '@/shared/antd-imports';
import { StatusTag } from '@/components/client-portal/v2';
import type { ClientRole } from '@/types/client-portal/v2/access';
import {
  SHARE_NS,
  applyRoleChange,
  effectiveAccessFlags,
  type AccessFlagsValue,
} from './share-helpers';

export { SHARE_NS };

interface ClientAccessControlProps {
  value: AccessFlagsValue;
  onChange: (next: AccessFlagsValue) => void;
  disabled?: boolean;
  /** `cards` for full modals (Edit user), `compact` for rows inside the Share dialog. */
  variant?: 'cards' | 'compact';
  ariaLabel?: string;
  /** The role can't be changed. */
  lockRole?: boolean;
  /** "Can approve" and "Sees billing" can't be changed, and nobody can be made a Client admin, who has both. */
  lockPermissions?: boolean;
}

const ROLE_OPTIONS: Array<{
  role: ClientRole;
  labelKey: string;
  defaultLabel: string;
  descKey: string;
  defaultDesc: string;
}> = [
  {
    role: 'member',
    labelKey: 'access.roleStandard',
    defaultLabel: 'Standard',
    descKey: 'access.roleStandardDesc',
    defaultDesc: 'Views assigned projects, comments, uploads files and submits change requests.',
  },
  {
    role: 'viewer',
    labelKey: 'access.roleReadOnly',
    defaultLabel: 'Read only',
    descKey: 'access.roleReadOnlyDesc',
    defaultDesc: 'Views assigned projects, milestones, tasks and files only. Cannot approve; billing can be turned on.',
  },
  {
    role: 'admin',
    labelKey: 'access.roleAdmin',
    defaultLabel: 'Client admin',
    descKey: 'access.roleAdminDesc',
    defaultDesc: 'Full access including approvals, billing and managing users if enabled.',
  },
];

/**
 * Reusable role + capability selector used in the Share dialog, Edit client user modal and
 * Add client dialog (when adding to an existing organization).
 *
 * Locks:
 * - Client admin: both "Can approve" and "Sees billing" locked on.
 * - Read only: "Can approve" locked off; "Sees billing" editable.
 * - Standard: both editable.
 */
export const ClientAccessControl = ({
  value,
  onChange,
  disabled = false,
  variant = 'compact',
  ariaLabel,
  lockRole = false,
  lockPermissions = false,
}: ClientAccessControlProps) => {
  const { t } = useTranslation(SHARE_NS);
  const { token } = theme.useToken();
  const effective = effectiveAccessFlags(value.role, value.can_approve, value.sees_billing);
  const isAdmin = effective.role === 'admin';
  const isViewer = effective.role === 'viewer';
  const roleOptions = ROLE_OPTIONS.filter(
    option => !lockPermissions || option.role !== 'admin' || isAdmin
  );

  const handleRoleChange = (nextRole: ClientRole) => {
    onChange(applyRoleChange(nextRole, effective));
  };

  const handleApproveChange = (checked: boolean) => {
    if (isAdmin || isViewer) return;
    onChange({ ...effective, can_approve: checked });
  };

  const handleBillingChange = (checked: boolean) => {
    if (isAdmin) return;
    onChange({ ...effective, sees_billing: checked });
  };

  const checkboxes = (
    <Flex gap={12} wrap="wrap" align="center">
      <Checkbox
        checked={effective.can_approve}
        disabled={disabled || lockPermissions || isAdmin || isViewer}
        onChange={event => handleApproveChange(event.target.checked)}
      >
        {t('access.canApprove', { defaultValue: 'Can approve' })}
      </Checkbox>
      <Checkbox
        checked={effective.sees_billing}
        disabled={disabled || lockPermissions || isAdmin}
        onChange={event => handleBillingChange(event.target.checked)}
      >
        {t('access.seesBilling', { defaultValue: 'Sees billing' })}
      </Checkbox>
    </Flex>
  );

  if (variant === 'compact') {
    return (
      <Flex vertical gap={8} style={{ minWidth: 0 }}>
        <Select<ClientRole>
          size="small"
          value={effective.role}
          disabled={disabled || lockRole}
          onChange={handleRoleChange}
          aria-label={ariaLabel ?? t('access.roleLabel', { defaultValue: 'Access level' })}
          style={{ width: '100%', maxWidth: 180 }}
          options={roleOptions.map(option => ({
            value: option.role,
            label: t(option.labelKey, { defaultValue: option.defaultLabel }),
          }))}
        />
        {checkboxes}
      </Flex>
    );
  }

  return (
    <Flex vertical gap={12} style={{ width: '100%' }}>
      <Radio.Group
        value={effective.role}
        onChange={event => handleRoleChange(event.target.value as ClientRole)}
        disabled={disabled || lockRole}
        aria-label={ariaLabel ?? t('access.roleLabel', { defaultValue: 'Access level' })}
        style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}
      >
        {roleOptions.map(option => {
          const selected = effective.role === option.role;
          return (
            <Radio
              key={option.role}
              value={option.role}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                margin: 0,
                padding: '10px 12px',
                border: `1px solid ${selected ? token.colorPrimary : token.colorBorderSecondary}`,
                borderRadius: 8,
                background: selected ? token.colorPrimaryBg : token.colorBgContainer,
              }}
            >
              <span style={{ display: 'block', fontWeight: 600, fontSize: 13 }}>
                {t(option.labelKey, { defaultValue: option.defaultLabel })}
              </span>
              <span
                style={{
                  display: 'block',
                  fontSize: 11.5,
                  color: token.colorTextSecondary,
                  marginTop: 2,
                }}
              >
                {t(option.descKey, { defaultValue: option.defaultDesc })}
              </span>
            </Radio>
          );
        })}
      </Radio.Group>

      <div
        style={{
          padding: '10px 12px',
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: 8,
          background: token.colorFillQuaternary,
        }}
      >
        <Typography.Text strong style={{ display: 'block', fontSize: 12.5, marginBottom: 6 }}>
          {t('access.extrasLabel', { defaultValue: 'Permissions' })}
        </Typography.Text>
        {checkboxes}
        {(isAdmin || isViewer) && (
          <Typography.Text
            type="secondary"
            style={{ display: 'block', fontSize: 11.5, marginTop: 6 }}
          >
            {isAdmin
              ? t('access.adminLockedNote', {
                  defaultValue: 'Client admins always can approve and see billing.',
                })
              : t('access.viewerLockedNote', {
                  defaultValue: 'Read-only users cannot approve.',
                })}
          </Typography.Text>
        )}
      </div>
    </Flex>
  );
};

/** Tells an account owner why the role and permissions can't be changed. */
export const OwnerAdminOnlyNote = () => {
  const { t } = useTranslation(SHARE_NS);
  return (
    <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
      {t('access.ownerAdminOnlyNote', {
        defaultValue:
          'Only a workspace owner or admin can change roles, add a Client admin, or change who can approve or see billing.',
      })}
    </Typography.Text>
  );
};

interface ClientAccessFlagTagsProps {
  role: ClientRole;
  canApprove?: boolean;
  seesBilling?: boolean;
}

/** Small tags showing effective "Can approve" and "Sees billing" permissions. */
export const ClientAccessFlagTags = ({
  role,
  canApprove = false,
  seesBilling = false,
}: ClientAccessFlagTagsProps) => {
  const { t } = useTranslation(SHARE_NS);
  const effective = effectiveAccessFlags(role, canApprove, seesBilling);

  if (!effective.can_approve && !effective.sees_billing) return null;

  return (
    <Flex gap={4} wrap="wrap">
      {effective.can_approve && (
        <StatusTag tone="green">
          {t('access.canApprove', { defaultValue: 'Can approve' })}
        </StatusTag>
      )}
      {effective.sees_billing && (
        <StatusTag tone="blue">
          {t('access.seesBilling', { defaultValue: 'Sees billing' })}
        </StatusTag>
      )}
    </Flex>
  );
};
