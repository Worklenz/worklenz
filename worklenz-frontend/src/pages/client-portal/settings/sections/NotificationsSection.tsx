import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SafetyCertificateOutlined } from '@ant-design/icons';
import { Alert, Flex, Switch, Typography, theme } from '@/shared/antd-imports';
import type {
  ClientNotificationEvent,
  PortalSettingsV2,
  TeamNotificationEvent,
} from '@/types/client-portal/v2';
import { SectionCard } from './SectionCard';

interface NotificationsSectionProps {
  settings: PortalSettingsV2;
  onChange: (patch: Partial<PortalSettingsV2>) => void;
}

interface EventRow<E extends string> {
  event: E;
  key: string;
  labelDefault: string;
  descriptionDefault: string;
}

const CLIENT_EVENTS: EventRow<ClientNotificationEvent>[] = [
  {
    event: 'approval_request',
    key: 'notifications.client.approvalRequest',
    labelDefault: 'New approval request',
    descriptionDefault: 'A client approver is asked to approve an item.',
  },
  {
    event: 'comment_or_reply',
    key: 'notifications.client.commentOrReply',
    labelDefault: 'Comment or reply',
    descriptionDefault: 'Someone replies in a client-visible discussion.',
  },
  {
    event: 'file_shared',
    key: 'notifications.client.fileShared',
    labelDefault: 'File shared',
    descriptionDefault: 'A file is marked Client Visible or a new version is uploaded.',
  },
  {
    event: 'milestone_change',
    key: 'notifications.client.milestoneChange',
    labelDefault: 'Milestone change',
    descriptionDefault: 'A client-visible milestone changes status or date.',
  },
  {
    event: 'project_update',
    key: 'notifications.client.projectUpdate',
    labelDefault: 'Project update',
    descriptionDefault: 'Project status changes or an update is published.',
  },
  {
    event: 'change_request_update',
    key: 'notifications.client.changeRequestUpdate',
    labelDefault: 'Change request update',
    descriptionDefault: 'Status, response or estimate changes on a request.',
  },
  {
    event: 'access_changes',
    key: 'notifications.client.accessChanges',
    labelDefault: 'Access changes',
    descriptionDefault: 'Invitation, role change or project assignment.',
  },
];

const TEAM_EVENTS: EventRow<TeamNotificationEvent>[] = [
  {
    event: 'client_comment',
    key: 'notifications.team.clientComment',
    labelDefault: 'New client comment',
    descriptionDefault: 'A client comments in a discussion.',
  },
  {
    event: 'approval_decision',
    key: 'notifications.team.approvalDecision',
    labelDefault: 'Client approval decision',
    descriptionDefault: 'A client approves or requests changes.',
  },
  {
    event: 'change_request',
    key: 'notifications.team.changeRequest',
    labelDefault: 'New change request or follow-up',
    descriptionDefault: 'A client submits a request or replies to a question.',
  },
  {
    event: 'client_file_upload',
    key: 'notifications.team.clientFileUpload',
    labelDefault: 'Client file upload',
    descriptionDefault: 'A client uploads a file to a project.',
  },
  {
    event: 'payment_submitted',
    key: 'notifications.team.paymentSubmitted',
    labelDefault: 'A client sends payment details',
    descriptionDefault: 'A client submits payment details for an invoice.',
  },
];

const useIsCompactViewport = (): boolean => {
  const [isCompact, setIsCompact] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(max-width: 560px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const query = window.matchMedia('(max-width: 560px)');
    const handleChange = (event: MediaQueryListEvent) => setIsCompact(event.matches);
    setIsCompact(query.matches);
    query.addEventListener('change', handleChange);
    return () => query.removeEventListener('change', handleChange);
  }, []);

  return isCompact;
};

interface EventTableProps<E extends string> {
  title: string;
  description?: string;
  rows: EventRow<E>[];
  emailValues: Record<E, boolean>;
  onToggleEmail: (event: E, enabled: boolean) => void;
  whatsappValues?: Record<E, boolean>;
  onToggleWhatsapp?: (event: E, enabled: boolean) => void;
}

const EventTable = <E extends string>({
  title,
  description,
  rows,
  emailValues,
  onToggleEmail,
  whatsappValues,
  onToggleWhatsapp,
}: EventTableProps<E>) => {
  const { t } = useTranslation('client-portal-v2-settings');
  const { token } = theme.useToken();
  const isCompact = useIsCompactViewport();
  const showWhatsapp = Boolean(whatsappValues && onToggleWhatsapp);

  const headerCell: React.CSSProperties = {
    padding: '8px 10px',
    fontWeight: 600,
    textAlign: 'center',
    verticalAlign: 'bottom',
    width: 112,
    borderBottom: `1px solid ${token.colorBorderSecondary}`,
  };
  const bodyCell: React.CSSProperties = {
    padding: '10px 10px',
    textAlign: 'center',
    borderBottom: `1px solid ${token.colorBorderSecondary}`,
  };

  if (isCompact) {
    return (
      <SectionCard title={title} description={description}>
        <Flex vertical>
          {rows.map((row, index) => {
            const label = t(row.key, { defaultValue: row.labelDefault });
            return (
              <div
                key={row.event}
                style={{
                  padding: '12px 0',
                  borderBottom:
                    index === rows.length - 1 ? 'none' : `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600 }}>{label}</div>
                <div style={{ fontSize: 11.5, color: token.colorTextSecondary, marginTop: 2 }}>
                  {t(`${row.key}Description`, { defaultValue: row.descriptionDefault })}
                </div>
                <Flex gap={16} wrap="wrap" style={{ marginTop: 10 }}>
                  <Flex align="center" gap={6}>
                    <Switch
                      size="small"
                      checked
                      disabled
                      aria-label={t('notifications.inAppLabel', {
                        event: label,
                        defaultValue: 'In-app: {{event}} (always on)',
                      })}
                    />
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t('notifications.inAppColumn', { defaultValue: 'In-app' })}
                    </Typography.Text>
                  </Flex>
                  <Flex align="center" gap={6}>
                    <Switch
                      size="small"
                      checked={emailValues[row.event] === true}
                      onChange={checked => onToggleEmail(row.event, checked)}
                      aria-label={t('notifications.emailLabel', {
                        event: label,
                        defaultValue: 'Email: {{event}}',
                      })}
                    />
                    <Typography.Text style={{ fontSize: 12 }}>
                      {t('notifications.emailColumn', { defaultValue: 'Email' })}
                    </Typography.Text>
                  </Flex>
                  {showWhatsapp && (
                    <Flex align="center" gap={6}>
                      <Switch
                        size="small"
                        checked={whatsappValues?.[row.event] === true}
                        onChange={checked => onToggleWhatsapp?.(row.event, checked)}
                        aria-label={t('notifications.whatsappLabel', {
                          event: label,
                          defaultValue: 'WhatsApp: {{event}}',
                        })}
                      />
                      <Typography.Text style={{ fontSize: 12 }}>
                        {t('notifications.whatsappColumn', { defaultValue: 'WhatsApp' })}
                      </Typography.Text>
                    </Flex>
                  )}
                </Flex>
              </div>
            );
          })}
        </Flex>
      </SectionCard>
    );
  }

  return (
    <SectionCard title={title} description={description}>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th
                scope="col"
                style={{ ...headerCell, textAlign: 'left', width: 'auto', paddingLeft: 0 }}
              >
                {t('notifications.eventColumn', { defaultValue: 'Event' })}
              </th>
              <th scope="col" style={headerCell}>
                <div>{t('notifications.inAppColumn', { defaultValue: 'In-app' })}</div>
                <div style={{ fontSize: 11, fontWeight: 400, color: token.colorTextSecondary }}>
                  {t('notifications.inAppHint', { defaultValue: 'always on' })}
                </div>
              </th>
              <th scope="col" style={headerCell}>
                <div>{t('notifications.emailColumn', { defaultValue: 'Email' })}</div>
                <div style={{ fontSize: 11, fontWeight: 400, color: token.colorTextSecondary }}>
                  {t('notifications.emailHint', { defaultValue: 'sent automatically' })}
                </div>
              </th>
              {showWhatsapp && (
                <th scope="col" style={headerCell}>
                  <div>{t('notifications.whatsappColumn', { defaultValue: 'WhatsApp' })}</div>
                  <div style={{ fontSize: 11, fontWeight: 400, color: token.colorTextSecondary }}>
                    {t('notifications.whatsappHint', { defaultValue: 'prepared for you to send' })}
                  </div>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => {
              const label = t(row.key, { defaultValue: row.labelDefault });
              return (
                <tr key={row.event}>
                  <td style={{ ...bodyCell, textAlign: 'left', paddingLeft: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{label}</div>
                    <div style={{ fontSize: 11.5, color: token.colorTextSecondary }}>
                      {t(`${row.key}Description`, { defaultValue: row.descriptionDefault })}
                    </div>
                  </td>
                  <td style={bodyCell}>
                    <Switch
                      checked
                      disabled
                      aria-label={t('notifications.inAppLabel', {
                        event: label,
                        defaultValue: 'In-app: {{event}} (always on)',
                      })}
                    />
                  </td>
                  <td style={bodyCell}>
                    <Switch
                      checked={emailValues[row.event] === true}
                      onChange={checked => onToggleEmail(row.event, checked)}
                      aria-label={t('notifications.emailLabel', {
                        event: label,
                        defaultValue: 'Email: {{event}}',
                      })}
                    />
                  </td>
                  {showWhatsapp && (
                    <td style={bodyCell}>
                      <Switch
                        checked={whatsappValues?.[row.event] === true}
                        onChange={checked => onToggleWhatsapp?.(row.event, checked)}
                        aria-label={t('notifications.whatsappLabel', {
                          event: label,
                          defaultValue: 'WhatsApp: {{event}}',
                        })}
                      />
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </SectionCard>
  );
};

export const NotificationsSection: React.FC<NotificationsSectionProps> = ({ settings, onChange }) => {
  const { t } = useTranslation('client-portal-v2-settings');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Alert
        type="info"
        showIcon
        icon={<SafetyCertificateOutlined />}
        message={t('notifications.banner', {
          defaultValue:
            'Notifications sent to clients never contain internal-only content in the title or body. In-app alerts are always on. Email is optional per event.',
        })}
      />
      <EventTable<ClientNotificationEvent>
        title={t('notifications.client.title', { defaultValue: 'Notifications to clients' })}
        description={t('notifications.whatsappHelper', {
          defaultValue:
            'WhatsApp messages are never sent on their own. A ticked box means we offer "Send on WhatsApp" with the message filled in.',
        })}
        rows={CLIENT_EVENTS}
        emailValues={settings.client_email_events}
        onToggleEmail={(event, enabled) =>
          onChange({ client_email_events: { ...settings.client_email_events, [event]: enabled } })
        }
        whatsappValues={settings.client_whatsapp_events}
        onToggleWhatsapp={(event, enabled) =>
          onChange({
            client_whatsapp_events: { ...settings.client_whatsapp_events, [event]: enabled },
          })
        }
      />
      <EventTable<TeamNotificationEvent>
        title={t('notifications.team.title', { defaultValue: 'Notifications to your team' })}
        rows={TEAM_EVENTS}
        emailValues={settings.team_email_events}
        onToggleEmail={(event, enabled) =>
          onChange({ team_email_events: { ...settings.team_email_events, [event]: enabled } })
        }
      />
    </div>
  );
};

export default NotificationsSection;
