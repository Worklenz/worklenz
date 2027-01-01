import { useTranslation } from 'react-i18next';
import {
  Button,
  CalendarOutlined,
  DeleteOutlined,
  Dropdown,
  EditOutlined,
  ExclamationCircleFilled,
  MoreOutlined,
  Popconfirm,
  UserSwitchOutlined,
} from '@/shared/antd-imports';
import { colors } from '@/styles/colors';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import { useTimeOffRole } from '@/hooks/useTimeOffRole';

interface MemberActionsMenuProps {
  member: ITeamMemberViewModel;
  permissions: { canManage: boolean; canEdit: boolean; canDeactivateOrDelete: boolean };
  onEdit: () => void;
  onManageTimeOff: () => void;
  onToggleStatus: () => void;
  onDelete: () => void;
}

const MemberActionsMenu = ({
  member,
  permissions,
  onEdit,
  onManageTimeOff,
  onToggleStatus,
  onDelete,
}: MemberActionsMenuProps) => {
  const { t } = useTranslation('settings/team-members');
  const { canManage, canEdit, canDeactivateOrDelete } = permissions;
  // Only Owner and Admin handle time off for other members; everyone else requests their own.
  const { isApprover } = useTimeOffRole();

  const confirm = (title: string, icon: React.ReactNode, onConfirm: () => void, label: string) => (
    <Popconfirm
      title={title}
      icon={icon}
      okText={t('okText', { defaultValue: 'Yes, proceed' })}
      cancelText={t('cancelText', { defaultValue: 'No, cancel' })}
      onConfirm={() => canManage && onConfirm()}
      disabled={!canManage}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>{label}</div>
    </Popconfirm>
  );

  const items = [
    {
      key: 'edit',
      label: t('editTooltip', { defaultValue: 'Edit member' }),
      icon: <EditOutlined />,
      disabled: !canEdit,
      onClick: onEdit,
    },
    ...(isApprover
      ? [
          {
            key: 'time-off',
            label: t('manageTimeOff', { defaultValue: 'Manage Time Off' }),
            icon: <CalendarOutlined />,
            onClick: onManageTimeOff,
          },
        ]
      : []),
    {
      key: 'status',
      icon: <UserSwitchOutlined />,
      disabled: !canDeactivateOrDelete,
      label: confirm(
        t('confirmActivateTitle', {
          defaultValue: "Are you sure you want to change this member's status?",
        }),
        <ExclamationCircleFilled style={{ color: colors.vibrantOrange }} />,
        onToggleStatus,
        member.active
          ? t('deactivateTooltip', { defaultValue: 'Deactivate member' })
          : t('activateTooltip', { defaultValue: 'Activate member' })
      ),
    },
    {
      key: 'delete',
      icon: <DeleteOutlined />,
      disabled: !canDeactivateOrDelete,
      danger: true,
      label: confirm(
        t('confirmDeleteTitle', { defaultValue: 'Are you sure you want to delete this member?' }),
        <ExclamationCircleFilled />,
        onDelete,
        t('deleteTooltip', { defaultValue: 'Delete member' })
      ),
    },
  ];

  return (
    <Dropdown menu={{ items }} trigger={['click']} placement="bottomRight">
      <Button
        size="small"
        icon={<MoreOutlined />}
        aria-label={t('memberActions', { defaultValue: 'Member actions' })}
        onClick={event => event.stopPropagation()}
      />
    </Dropdown>
  );
};

export default MemberActionsMenu;
