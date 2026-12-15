import { useTranslation } from 'react-i18next';
import { Button, Flex, Tag, Typography } from '@/shared/antd-imports';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import { isLeadershipRole } from '../utils/team-member-permissions';

interface TeamLeadCellProps {
  member: ITeamMemberViewModel;
  canRemove: boolean;
  onRemove: () => void;
}

const TeamLeadCell = ({ member, canRemove, onRemove }: TeamLeadCellProps) => {
  const { t } = useTranslation('settings/team-members');

  if (isLeadershipRole(member.role_name)) {
    return <Typography.Text type="secondary">-</Typography.Text>;
  }

  if (!member.reports_to_member_id || !member.current_team_lead_name) {
    return (
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {t('unassignedText', { defaultValue: 'Unassigned' })}
      </Typography.Text>
    );
  }

  return (
    <Flex align="center" gap={8}>
      <Tag color="blue" style={{ margin: 0 }}>
        {member.current_team_lead_name}
      </Tag>
      {canRemove && (
        <Button
          size="small"
          type="text"
          danger
          onClick={event => {
            event.stopPropagation();
            onRemove();
          }}
          style={{ padding: '0 4px', height: 'auto' }}
        >
          ×
        </Button>
      )}
    </Flex>
  );
};

export default TeamLeadCell;
