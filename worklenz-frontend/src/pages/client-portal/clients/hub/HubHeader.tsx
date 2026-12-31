import { useTranslation } from 'react-i18next';
import {
  CheckCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  MessageOutlined,
  MoreOutlined,
  ShareAltOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { Button, Card, Dropdown, Flex, Tooltip, Typography, theme } from '@/shared/antd-imports';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { toggleClientDetailsDrawer } from '@/features/clients-portal/clients/clients-slice';
import {
  OrganizationAccessTag,
  PortalAvatar,
  type ClientOrganizationActions,
} from '@/components/client-portal/v2';
import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import type { ClientOrganization } from '@/types/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { AccountOwnerPicker } from './AccountOwnerPicker';
import { NewMenu, type NewItemKind } from './NewMenu';
import { HUB_NS } from './hub-helpers';
import { SHARE_NS } from '../../share/ClientAccessControl';
import type { ClientPreview } from './useClientPreview';
import type { BoardRowQuery } from './types';

interface HubHeaderProps {
  organization: ClientOrganization;
  boardQuery: BoardRowQuery;
  preview: ClientPreview;
  organizationActions: ClientOrganizationActions;
  onShare: () => void;
  onMessage: () => void;
  onNew: (kind: NewItemKind) => void;
}

/** Who this client is, who looks after them, and the actions staff reach for most. */
export const HubHeader = ({
  organization,
  boardQuery,
  preview,
  organizationActions,
  onShare,
  onMessage,
  onNew,
}: HubHeaderProps) => {
  const { t } = useTranslation(HUB_NS);
  const { t: tShare } = useTranslation(SHARE_NS);
  const { token } = theme.useToken();
  const dispatch = useAppDispatch();
  const isAdmin = useIsPortalAdmin();
  const name = decodeHtmlEntities(organization.name);
  const contact = boardQuery.currentData?.body?.primary_contact;
  const contactName = decodeHtmlEntities(contact?.name ?? organization.primary_contact_name ?? '');
  const contactEmail = contact?.email ?? organization.primary_contact_email;
  const contactPhone = contact?.phone ?? organization.phone;
  // A discussion needs somebody who can sign in to read it.
  const canMessage = organization.active_users > 0;

  return (
    <Card size="small" style={{ borderRadius: 8, marginBottom: 8 }}>
      <Flex justify="space-between" align="flex-start" gap={16} wrap="wrap">
        <Flex gap={14} align="flex-start" style={{ minWidth: 0, flex: '1 1 320px' }}>
          <PortalAvatar name={name} color={organization.color} size={44} />
          <div style={{ minWidth: 0 }}>
            <Flex align="center" gap={8} wrap="wrap">
              <Typography.Title level={4} style={{ margin: 0, wordBreak: 'break-word' }}>
                {name}
              </Typography.Title>
              <OrganizationAccessTag access={organization.portal_access} />
            </Flex>
            <Flex
              gap={12}
              wrap="wrap"
              style={{ fontSize: 12.5, color: token.colorTextSecondary, marginTop: 4 }}
            >
              <span>
                {contactName
                  ? t('header.primaryContact', {
                      name: contactName,
                      defaultValue: 'Primary contact: {{name}}',
                    })
                  : t('header.noContact', { defaultValue: 'No primary contact' })}
              </span>
              {contactEmail && (
                <Typography.Link href={`mailto:${contactEmail}`}>{contactEmail}</Typography.Link>
              )}
              {contactPhone && (
                <Typography.Link href={`tel:${contactPhone}`}>{contactPhone}</Typography.Link>
              )}
            </Flex>
            <div style={{ marginTop: 6 }}>
              <AccountOwnerPicker organizationId={organization.id} boardQuery={boardQuery} />
            </div>
          </div>
        </Flex>

        <Flex align="center" gap={8} wrap="wrap">
          <Button icon={<ShareAltOutlined />} onClick={onShare}>
            {tShare('share.button', { defaultValue: 'Share' })}
          </Button>
          <Tooltip
            title={
              canMessage
                ? undefined
                : t('header.messageDisabled', {
                    defaultValue: 'Nobody at this client can sign in yet.',
                  })
            }
          >
            <Button icon={<MessageOutlined />} disabled={!canMessage} onClick={onMessage}>
              {t('header.message', { defaultValue: 'Message' })}
            </Button>
          </Tooltip>
          <Tooltip
            title={
              preview.canPreview
                ? undefined
                : t('header.previewDisabled', {
                    defaultValue:
                      'Invite someone and share a project with them to preview their portal.',
                  })
            }
          >
            <Button icon={<EyeOutlined />} disabled={!preview.canPreview} onClick={preview.open}>
              {t('header.preview', { defaultValue: 'Preview as client' })}
            </Button>
          </Tooltip>
          <NewMenu clientName={name} onSelect={onNew} />
          {isAdmin && (
            <Dropdown
              menu={{
                items: [
                  {
                    key: 'edit',
                    icon: <EditOutlined />,
                    label: t('header.edit', { defaultValue: 'Edit client' }),
                    onClick: () => dispatch(toggleClientDetailsDrawer(organization.id)),
                  },
                  { type: 'divider' as const },
                  organization.status === 'inactive'
                    ? {
                        key: 'reactivate',
                        icon: <CheckCircleOutlined />,
                        label: t('header.reactivate', { defaultValue: 'Reactivate client' }),
                        onClick: () => organizationActions.onReactivate(organization),
                      }
                    : {
                        key: 'deactivate',
                        icon: <StopOutlined />,
                        label: t('header.deactivate', { defaultValue: 'Deactivate client' }),
                        onClick: () => organizationActions.onDeactivate(organization),
                      },
                  {
                    key: 'delete',
                    danger: true,
                    icon: <DeleteOutlined />,
                    label: t('header.delete', { defaultValue: 'Delete client' }),
                    onClick: () => organizationActions.onDelete(organization),
                  },
                ],
              }}
              trigger={['click']}
            >
              <Button
                icon={<MoreOutlined />}
                aria-label={t('header.actionsLabel', { defaultValue: 'Client actions' })}
              />
            </Dropdown>
          )}
        </Flex>
      </Flex>
    </Card>
  );
};
