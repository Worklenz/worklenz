import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { EyeOutlined, SettingOutlined, ShareAltOutlined, UserAddOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, theme } from '@/shared/antd-imports';
import { useGetPortalClientUsersQuery } from '@/api/client-portal/portal-access-api';
import {
  OrganizationAccessTag,
  PortalAvatar,
  RoleTag,
  UserStatusTag,
} from '@/components/client-portal/v2';
import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import type { ClientWorkspaceOverview } from '@/types/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { portalPaths } from '../../portal-paths';
import { ClientAccessFlagTags, SHARE_NS } from '../../share/ClientAccessControl';
import type { HubTab } from '../workspace/workspace-helpers';
import { HUB_NS } from './hub-helpers';
import { SectionState } from './SectionState';
import type { ClientPreview } from './useClientPreview';

const PEOPLE_SHOWN = 4;

interface PortalStatusPanelProps {
  overview: ClientWorkspaceOverview;
  preview: ClientPreview;
  onShare: () => void;
  onInvite: () => void;
  onOpenTab: (tab: HubTab) => void;
}

/** Whether this client can get into their portal, who can, and what to do about it. */
export const PortalStatusPanel = ({
  overview,
  preview,
  onShare,
  onInvite,
  onOpenTab,
}: PortalStatusPanelProps) => {
  const { t } = useTranslation(HUB_NS);
  const { t: tShare } = useTranslation(SHARE_NS);
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const isAdmin = useIsPortalAdmin();
  const { organization } = overview;
  const query = useGetPortalClientUsersQuery({
    organization_id: organization.id,
    page: 1,
    limit: PEOPLE_SHOWN,
  });
  const people = query.currentData?.body?.items ?? [];
  const expiredInvites = overview.needs_attention.filter(item => item.kind === 'invite_expired');
  const title = t('portal.title', { defaultValue: 'Client portal' });

  return (
    <section aria-label={title}>
      <Card
        size="small"
        title={title}
        extra={<OrganizationAccessTag access={organization.portal_access} />}
      >
        <Flex vertical gap={12}>
          <div style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
            <div>
              {t('portal.counts', {
                active: organization.active_users,
                invited: organization.invited_users,
                deactivated: organization.deactivated_users,
                defaultValue:
                  '{{active}} active · {{invited}} invited · {{deactivated}} deactivated',
              })}
            </div>
            <div>
              {t('portal.sharedProjects', {
                count: organization.portal_projects,
                defaultValue: 'Projects shared in the portal: {{count}}',
              })}
            </div>
          </div>

          {expiredInvites.map(item => (
            <Alert
              key={item.target.id}
              type="warning"
              showIcon
              message={
                item.flag
                  ? t('portal.inviteExpiredAsked', {
                      name: decodeHtmlEntities(item.label),
                      defaultValue: '{{name}}’s invitation expired and they asked for a new link',
                    })
                  : t('portal.inviteExpired', {
                      name: decodeHtmlEntities(item.label),
                      defaultValue: '{{name}}’s invitation expired',
                    })
              }
              action={
                <Button size="small" onClick={() => onOpenTab('people')}>
                  {t('portal.review', { defaultValue: 'Review' })}
                </Button>
              }
            />
          ))}

          <SectionState
            isLoading={query.isLoading || (query.isFetching && !query.currentData)}
            isError={query.isError}
            isEmpty={people.length === 0}
            errorText={t('portal.peopleError', { defaultValue: 'The people could not be loaded.' })}
            emptyText={t('portal.noPeople', {
              defaultValue: 'Nobody has access yet. Invite someone to get started.',
            })}
            onRetry={() => query.refetch()}
          >
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {people.map(person => (
                <li key={person.id}>
                  <Flex align="center" gap={8} wrap="wrap" style={{ padding: '4px 0' }}>
                    <PortalAvatar name={decodeHtmlEntities(person.name)} />
                    <span style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
                      {decodeHtmlEntities(person.name)}
                    </span>
                    <RoleTag role={person.role} />
                    <ClientAccessFlagTags
                      role={person.role}
                      canApprove={person.can_approve}
                      seesBilling={person.sees_billing}
                    />
                    <UserStatusTag user={person} />
                  </Flex>
                </li>
              ))}
            </ul>
          </SectionState>

          <Button
            type="link"
            onClick={() => onOpenTab('people')}
            style={{ alignSelf: 'flex-start', padding: 0 }}
          >
            {t('portal.managePeople', { defaultValue: 'Manage people' })}
          </Button>

          <Flex gap={8} wrap="wrap">
            <Button type="primary" icon={<ShareAltOutlined />} onClick={onShare}>
              {tShare('share.button', { defaultValue: 'Share' })}
            </Button>
            <Button icon={<UserAddOutlined />} onClick={onInvite}>
              {t('portal.invite', { defaultValue: 'Invite someone' })}
            </Button>
            <Button icon={<EyeOutlined />} disabled={!preview.canPreview} onClick={preview.open}>
              {t('portal.preview', { defaultValue: 'Preview portal' })}
            </Button>
            {isAdmin && (
              <Button icon={<SettingOutlined />} onClick={() => navigate(portalPaths.settings)}>
                {t('portal.settings', { defaultValue: 'Portal settings' })}
              </Button>
            )}
          </Flex>
        </Flex>
      </Card>
    </section>
  );
};
