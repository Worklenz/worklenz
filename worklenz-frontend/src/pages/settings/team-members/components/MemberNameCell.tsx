import { useTranslation } from 'react-i18next';
import {
  Avatar,
  Badge,
  Button,
  EditOutlined,
  Flex,
  Tooltip,
  Typography,
} from '@/shared/antd-imports';
import { colors } from '@/styles/colors';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';

interface MemberNameCellProps {
  member: ITeamMemberViewModel;
  canRename: boolean;
  onOpen: () => void;
  onRename: () => void;
}

const MemberNameCell = ({ member, canRename, onOpen, onRename }: MemberNameCellProps) => {
  const { t } = useTranslation('settings/team-members');
  const pendingText = t('pendingInvitationText', { defaultValue: '(Invitation pending)' });

  return (
    <Flex align="center" gap={8} style={{ width: '100%' }} onClick={onOpen}>
      <Avatar size={28} src={member.avatar_url} style={{ backgroundColor: member.color_code }}>
        {member.name?.charAt(0)}
      </Avatar>

      <Flex vertical gap={2} style={{ minWidth: 0, flex: 1 }}>
        <Flex align="center" gap={4} className="team-member-name-row">
          <span style={{ cursor: 'pointer', textTransform: 'capitalize', width: 'fit-content' }}>
            {member.name}
          </span>
          {canRename && (
            <Tooltip title={t('renameMemberTooltip', { defaultValue: 'Rename member' })}>
              <Button
                size="small"
                type="text"
                className="team-member-name-edit-button"
                aria-label={t('renameMemberTooltip', { defaultValue: 'Rename member' })}
                icon={<EditOutlined />}
                onClick={event => {
                  event.stopPropagation();
                  onRename();
                }}
              />
            </Tooltip>
          )}
        </Flex>

        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {[member.email, member.job_title].filter(Boolean).join(' · ')}
        </Typography.Text>

        {member.pending_invitation && (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {pendingText}
          </Typography.Text>
        )}

        {!member.active && (
          <Typography.Text style={{ color: colors.vibrantOrange, fontWeight: 500 }}>
            {t('deactivatedText', { defaultValue: '(Currently deactivated)' })}
          </Typography.Text>
        )}
      </Flex>

      {member.is_online && <Badge color={colors.limeGreen} />}
    </Flex>
  );
};

export default MemberNameCell;
