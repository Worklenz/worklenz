import { IWorklenzNotification } from '@/types/notifications/notifications.types';
import { BankOutlined } from '@/shared/antd-imports';
import { Button, Tag, Typography } from '@/shared/antd-imports';
import DOMPurify from 'dompurify';
import React, { useState } from 'react';
import { fromNow } from '@/utils/dateUtils';
import { renderNotificationMessage } from '@/utils/notification-message-renderer';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { useTranslation } from 'react-i18next';
import './notification-item.css';

const { Text } = Typography;

interface NotificationItemProps {
  notification: IWorklenzNotification;
  isUnreadNotifications?: boolean;
  markNotificationAsRead?: (id: string) => Promise<void>;
  goToUrl?: (e: React.MouseEvent, notification: IWorklenzNotification) => Promise<void>;
}

const NotificationItem = ({
  notification,
  isUnreadNotifications = true,
  markNotificationAsRead,
  goToUrl,
}: NotificationItemProps) => {
  const { t } = useTranslation('navbar');
  const { t: tNotifications } = useTranslation('notifications');
  const [loading, setLoading] = useState(false);

  const handleNotificationClick = async (e: React.MouseEvent) => {
    await goToUrl?.(e, notification);
    await markNotificationAsRead?.(notification.id);
  };

  const handleMarkAsRead = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!notification.id) return;

    setLoading(true);
    try {
      await markNotificationAsRead?.(notification.id);
    } finally {
      setLoading(false);
    }
  };

  const createSafeHtml = (html: string) => {
    return { __html: DOMPurify.sanitize(html) };
  };

  const notificationMessage = renderNotificationMessage(notification, tNotifications);

  // What's New release notifications are app-wide, not team-scoped, even though
  // the row stores the user's current team_id.
  const showTeamName = Boolean(notification.team) && !notification.release_id;

  return (
    <div
      style={{
        width: 'auto',
        cursor: notification.url || notification.release_id ? 'pointer' : 'default',
      }}
      onClick={handleNotificationClick}
      className="ant-notification-notice worklenz-notification rounded-4"
    >
      <div className="ant-notification-notice-content">
        <div className="ant-notification-notice-description">
          {/* Team name */}
          {showTeamName && (
            <div className="mb-1">
              <Text type="secondary">
                <BankOutlined /> {decodeHtmlEntities(notification.team)}
              </Text>
            </div>
          )}

          {/* Message with HTML content */}
          <div className="mb-1" dangerouslySetInnerHTML={createSafeHtml(notificationMessage)} />

          {/* Project tag */}
          {notification.project && (
            <div>
              <Tag color={notification.color || undefined}>{decodeHtmlEntities(notification.project)}</Tag>
            </div>
          )}
        </div>

        {/* Footer with mark as read button and timestamp */}
        <div className="d-flex align-items-baseline justify-content-between mt-1">
          {isUnreadNotifications && markNotificationAsRead && (
            <Button
              loading={loading}
              type="link"
              size="small"
              className="p-0"
              onClick={e => handleMarkAsRead(e)}
            >
              {t('notificationsDrawer.markAsRead', { defaultValue: 'Mark as read' })}
            </Button>
          )}
          <Text type="secondary" className="small">
            {notification.created_at ? fromNow(notification.created_at) : ''}
          </Text>
        </div>
      </div>
    </div>
  );
};

export default NotificationItem;
