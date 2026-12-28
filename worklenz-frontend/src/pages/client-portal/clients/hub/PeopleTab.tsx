import { useTranslation } from 'react-i18next';
import { UserAddOutlined } from '@ant-design/icons';
import { Button, Flex, Typography } from '@/shared/antd-imports';
import { ClientUsersPanel } from '../users/ClientUsersPanel';
import { HUB_NS } from './hub-helpers';

interface PeopleTabProps {
  organizationId: string;
  organizationName: string;
  onInvite: () => void;
}

/** The people at this client who can sign in, each seeing only the projects assigned to them. */
export const PeopleTab = ({ organizationId, organizationName, onInvite }: PeopleTabProps) => {
  const { t } = useTranslation(HUB_NS);

  return (
    <div>
      <Flex
        justify="space-between"
        align="center"
        wrap="wrap"
        gap={12}
        style={{ marginBottom: 12 }}
      >
        <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
          {t('people.description', {
            name: organizationName,
            defaultValue:
              'People at {{name}} who can sign in. Each sees only the projects assigned to them.',
          })}
        </Typography.Text>
        <Button type="primary" size="small" icon={<UserAddOutlined />} onClick={onInvite}>
          {t('people.invite', { defaultValue: 'Invite person' })}
        </Button>
      </Flex>
      <ClientUsersPanel organizationId={organizationId} />
    </div>
  );
};
