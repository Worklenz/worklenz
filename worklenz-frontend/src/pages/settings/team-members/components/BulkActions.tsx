import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Flex, theme, UsergroupAddOutlined } from '@/shared/antd-imports';
import { BulkAssignManagerDrawer } from '@/components/settings/bulk-assign-manager-drawer';
import { BulkAssignOrganizationDrawer } from '@/components/settings/bulk-assign-organization-drawer';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';

type BulkAction = 'team-lead' | 'practice' | 'department';

interface BulkActionsProps {
  selectedMembers: ITeamMemberViewModel[];
  onComplete: () => void;
}

/** Floating bulk action bar and the drawers it opens. */
const BulkActions = ({ selectedMembers, onComplete }: BulkActionsProps) => {
  const { t } = useTranslation('settings/team-members');
  const { token } = theme.useToken();
  const [action, setAction] = useState<BulkAction | null>(null);
  const count = selectedMembers.length;
  const close = () => setAction(null);

  return (
    <>
      {count > 0 && (
        <div
          style={{
            position: 'fixed',
            bottom: 24,
            right: 24,
            zIndex: 1000,
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)',
            borderRadius: 8,
            background: token.colorBgContainer,
            padding: 8,
          }}
        >
          <Flex gap={8} wrap="wrap" align="center">
            <Button
              type="primary"
              size="large"
              icon={<UsergroupAddOutlined />}
              onClick={() => setAction('team-lead')}
            >
              {t('bulk_assign_team_lead', { defaultValue: 'Assign Team Lead' })} ({count})
            </Button>
            <Button type="primary" size="large" onClick={() => setAction('practice')}>
              {t('assign_practice', { defaultValue: 'Assign Practice' })} ({count})
            </Button>
            <Button type="primary" size="large" onClick={() => setAction('department')}>
              {t('assign_department', { defaultValue: 'Assign Department' })} ({count})
            </Button>
          </Flex>
        </div>
      )}

      <BulkAssignManagerDrawer
        open={action === 'team-lead'}
        onClose={close}
        selectedMembers={selectedMembers}
        onAssignmentComplete={onComplete}
      />
      {(['practice', 'department'] as const).map(type => (
        <BulkAssignOrganizationDrawer
          key={type}
          open={action === type}
          onClose={close}
          selectedMembers={selectedMembers}
          assignmentType={type}
          onAssignmentComplete={onComplete}
        />
      ))}
    </>
  );
};

export default BulkActions;
