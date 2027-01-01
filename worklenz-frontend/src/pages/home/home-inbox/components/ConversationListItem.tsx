import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import dayjs from 'dayjs';
import { formatDate } from '@/utils/dateUtils';
import { LockOutlined, PushpinFilled, PushpinOutlined } from '@/shared/icons';
import { theme } from '@/shared/antd-imports';
import { InboxConversation } from '../hooks/useInboxConversations';

export const formatTime = (timeString?: string, yesterdayLabel = 'Yesterday', language?: string) => {
  if (!timeString) return '';
  const date = dayjs(timeString);
  if (!date.isValid()) return '';
  const now = dayjs();
  if (date.isSame(now, 'day')) return date.format('HH:mm');
  if (date.isSame(now.subtract(1, 'day'), 'day')) return yesterdayLabel;
  return formatDate(date, 'ddd', language);
};

interface ConversationListItemProps {
  conversation: InboxConversation;
  isActive: boolean;
  isPinned: boolean;
  showCategoryTag?: boolean;
  onClick: () => void;
  onTogglePin: () => void;
}

const ConversationListItem: React.FC<ConversationListItemProps> = ({
  conversation,
  isActive,
  isPinned,
  showCategoryTag,
  onClick,
  onTogglePin,
}) => {
  const { t, i18n } = useTranslation('home-inbox');
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);

  const hoverBg = 'var(--wl-hover)';
  const textSec = 'var(--wl-text-3)';
  const tagBg = 'var(--wl-active)';

  const isDiscussion = conversation.category === 'client' && conversation.clientKind === 'discussion';
  const isUnread = Boolean(conversation.unreadCount && conversation.unreadCount > 0);
  const timeText = conversation.lastMessageTime
    ? formatTime(conversation.lastMessageTime, t('yesterday', { defaultValue: 'Yesterday' }), i18n.language)
    : '';

  const topicText = isDiscussion
    ? conversation.isGeneralThread
      ? t('generalConversation', { defaultValue: 'General conversation' })
      : [conversation.projectName, conversation.topicLabel].filter(Boolean).join(' · ')
    : conversation.category === 'project'
      ? conversation.authorName || conversation.participants?.[0] || ''
      : '';

  const subtitleText = [topicText || null, timeText || null].filter(Boolean).join(' · ');

  const previewText =
    conversation.lastMessage ||
    (isDiscussion && conversation.lastAttachmentCount
      ? t('attachmentsPreview', {
          count: conversation.lastAttachmentCount,
          defaultValue: '{{count}} attachment(s)',
        })
      : conversation.category === 'project'
        ? t('noUpdatesYet', { defaultValue: 'No updates yet' })
        : t('noMessagesYet', { defaultValue: 'No messages yet' }));

  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={isActive ? 'true' : undefined}
      onClick={onClick}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        margin: '0 8px 2px',
        padding: '9px 10px',
        borderRadius: 6,
        cursor: 'pointer',
        background: isActive ? 'var(--wl-active)' : hovered ? hoverBg : 'transparent',
        transition: 'background .1s',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div
          style={{
            fontWeight: isUnread ? 600 : 500,
            fontSize: 13,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            minWidth: 0,
          }}
        >
          {conversation.category === 'project' && (
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                flexShrink: 0,
                background: conversation.colorCode || 'var(--wl-primary)',
              }}
            />
          )}
          {isDiscussion && isUnread && (
            <span
              aria-label={t('unread', { defaultValue: 'Unread' })}
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                flexShrink: 0,
                background: token.colorPrimary,
              }}
            />
          )}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {isDiscussion ? conversation.clientName || conversation.name : conversation.name}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {showCategoryTag && (
            <span
              style={{
                background: tagBg,
                color: textSec,
                borderRadius: 4,
                fontSize: 11,
                fontWeight: 500,
                padding: '1px 6px',
                lineHeight: '16px',
                flexShrink: 0,
              }}
            >
              {conversation.category === 'project'
                ? t('categoryProject', { defaultValue: 'Project' })
                : t('categoryClient', { defaultValue: 'Client' })}
            </span>
          )}
          {(hovered || isPinned) && (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                onTogglePin();
              }}
              aria-label={isPinned ? t('unpinChat', { defaultValue: 'Unpin chat' }) : t('pinChat', { defaultValue: 'Pin chat' })}
              title={isPinned ? t('unpinChat', { defaultValue: 'Unpin chat' }) : t('pinChat', { defaultValue: 'Pin chat' })}
              style={{
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                padding: 0,
                lineHeight: 1,
                color: isPinned ? 'var(--wl-primary)' : textSec,
                fontSize: 12,
              }}
            >
              {isPinned ? <PushpinFilled /> : <PushpinOutlined />}
            </button>
          )}
          {!isDiscussion && !!conversation.unreadCount && (
            <span className="wl-badge">
              {conversation.unreadCount}
            </span>
          )}
        </div>
      </div>
      {subtitleText && (
        <div
          style={{
            fontSize: 11,
            color: textSec,
            marginTop: 2,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {subtitleText}
        </div>
      )}
      <div
        style={{
          fontSize: 12,
          color: textSec,
          marginTop: 3,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontWeight: isUnread ? 600 : 400,
        }}
      >
        {isDiscussion && conversation.lastIsInternal && (
          <LockOutlined
            aria-label={t('internalPreview', { defaultValue: 'Internal comment' })}
            style={{ marginInlineEnd: 4, fontSize: 11 }}
          />
        )}
        {previewText}
      </div>
    </div>
  );
};

export default ConversationListItem;
