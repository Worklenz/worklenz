import { useTranslation } from 'react-i18next';
import { ShareAltOutlined, UserAddOutlined } from '@ant-design/icons';
import { Button, Flex, Typography } from '@/shared/antd-imports';
import { ClientUsersPanel } from '../users/ClientUsersPanel';
import { SHARE_NS } from '../../share/ClientAccessControl';
import { HUB_NS } from './hub-helpers';

interface PeopleTabProps {
  organizationId: string;
  organizationName: string;
  onShare: () => void;
  onInvite: () => void;
}

/** The people at this client who can sign in, each seeing only the projects assigned to them. */
export const PeopleTab = ({ organizationId, organizationName, onShare, onInvite }: PeopleTabProps) => {
  const { t } = useTranslation(HUB_NS);
  const { t: tShare } = useTranslation(SHARE_NS);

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
        <Flex gap={8} wrap="wrap">
          <Button size="small" icon={<ShareAltOutlined />} onClick={onShare}>
            {tShare('share.button', { defaultValue: 'Share' })}
          </Button>
          <Button type="primary" size="small" icon={<UserAddOutlined />} onClick={onInvite}>
            {t('people.invite', { defaultValue: 'Invite person' })}
          </Button>
        </Flex>
      </Flex>
      <ClientUsersPanel organizationId={organizationId} />
    </div>
  );
};
