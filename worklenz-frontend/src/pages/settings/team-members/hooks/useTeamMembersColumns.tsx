import { useTranslation } from 'react-i18next';
import { TableProps, Typography } from '@/shared/antd-imports';
import { getRoleColor, ROLE_DEFINITIONS } from '@/types/roles/role.types';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import { normalizeRoleName } from '@/utils/role-permissions.utils';
import { ITeamMembersPagination } from './useTeamMembersList';
import {
  canManageMember,
  getMemberPermissions,
  isPrivilegedViewer,
  IViewer,
} from '../utils/team-member-permissions';
import MemberActionsMenu from '../components/MemberActionsMenu';
import MemberNameCell from '../components/MemberNameCell';
import TeamLeadCell from '../components/TeamLeadCell';

interface Options {
  viewer: IViewer;
  pagination: ITeamMembersPagination;
  onOpenMember: (member: ITeamMemberViewModel) => void;
  onManageTimeOff: (member: ITeamMemberViewModel) => void;
  onToggleStatus: (member: ITeamMemberViewModel) => void;
  onDelete: (member: ITeamMemberViewModel) => void;
  onRemoveTeamLead: (member: ITeamMemberViewModel) => void;
}

export const useTeamMembersColumns = ({
  viewer,
  pagination,
  onOpenMember,
  onManageTimeOff,
  onToggleStatus,
  onDelete,
  onRemoveTeamLead,
}: Options): TableProps<ITeamMemberViewModel>['columns'] => {
  const { t } = useTranslation('settings/team-members');
  const isPrivileged = isPrivilegedViewer(viewer);

  const sortable = (field: string) => ({
    key: field,
    dataIndex: field,
    sorter: true,
    sortDirections: ['ascend' as const, 'descend' as const, 'ascend' as const],
    sortOrder:
      pagination.field === field
        ? pagination.order === 'asc'
          ? ('ascend' as const)
          : ('descend' as const)
        : null,
  });

  const openOnClick = (member: ITeamMemberViewModel) => {
    const canManage = canManageMember(viewer, member.role_name);
    return {
      onClick: () => {
        if (canManage) onOpenMember(member);
      },
      style: { cursor: canManage ? 'pointer' : 'default' },
    };
  };

  const assignmentColumn = (field: 'department_name' | 'practice_name', title: string) => ({
    ...sortable(field),
    title,
    onCell: openOnClick,
    render: (_: unknown, member: ITeamMemberViewModel) =>
      member[field] ? (
        <Typography.Text>{member[field]}</Typography.Text>
      ) : (
        <Typography.Text type="secondary">—</Typography.Text>
      ),
  });

  return [
    {
      ...sortable('name'),
      title: t('memberColumn', { defaultValue: 'Member' }),
      render: (_, member) => {
        const { canManage, canRename } = getMemberPermissions(viewer, member);
        return (
          <MemberNameCell
            member={member}
            canRename={canRename}
            onOpen={() => canManage && onOpenMember(member)}
            onRename={() => onOpenMember(member)}
          />
        );
      },
    },
    assignmentColumn('department_name', t('departmentLabel', { defaultValue: 'Department' })),
    assignmentColumn('practice_name', t('practiceLabel', { defaultValue: 'Practice' })),
    {
      // Sorts by role_level, which the backend orders Owner → Admin → Team Lead → others.
      ...sortable('role_level'),
      title: t('teamAccessColumn', { defaultValue: 'Team Access' }),
      onCell: openOnClick,
      render: (_, member) => {
        const role = ROLE_DEFINITIONS[normalizeRoleName(member.role_name)];
        return (
          <Typography.Text
            style={{ color: getRoleColor(member.role_name || ''), textTransform: 'capitalize' }}
          >
            {t(role.labelKey, { defaultValue: role.labelDefaultValue })}
          </Typography.Text>
        );
      },
    },
    {
      key: 'team_lead_assignment',
      title: t('teamLeadColumn', { defaultValue: 'Team Lead' }),
      render: (_, member) => (
        <TeamLeadCell
          member={member}
          canRemove={isPrivileged}
          onRemove={() => onRemoveTeamLead(member)}
        />
      ),
    },
    {
      ...sortable('projects_count'),
      title: t('projectsColumn', { defaultValue: 'Projects' }),
      onCell: openOnClick,
      render: (_, member) => <Typography.Text>{member.projects_count}</Typography.Text>,
    },
    {
      key: 'actionBtns',
      width: 60,
      render: (_, member) => {
        if (!isPrivileged) return null;
        const permissions = getMemberPermissions(viewer, member);
        return (
          <MemberActionsMenu
            member={member}
            permissions={permissions}
            onEdit={() => permissions.canEdit && onOpenMember(member)}
            onManageTimeOff={() => onManageTimeOff(member)}
            onToggleStatus={() => onToggleStatus(member)}
            onDelete={() => onDelete(member)}
          />
        );
      },
    },
  ];
};
