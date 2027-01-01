import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import dayjs from 'dayjs';
import { formatDate } from '@/utils/dateUtils';
import { LockOutlined, PushpinFilled, PushpinOutlined } from '@ant-design/icons';
import { theme } from '@/shared/antd-imports';
import { useAppSelector } from '@/hooks/useAppSelector';
import { themeWiseColor } from '@utils/themeWiseColor';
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
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const [hovered, setHovered] = useState(false);

  const border = themeWiseColor('#e6e8ec', '#2b2e38', themeMode);
  const hoverBg = themeWiseColor('rgba(0,0,0,.04)', 'rgba(255,255,255,.06)', themeMode);
  const textSec = themeWiseColor('rgba(0,0,0,.45)', 'rgba(255,255,255,.45)', themeMode);
  const tagBg = themeWiseColor('rgba(0,0,0,.06)', 'rgba(255,255,255,.1)', themeMode);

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
        padding: '12px 14px',
        cursor: 'pointer',
        borderBottom: `1px solid ${border}`,
        background: isActive || hovered ? hoverBg : 'transparent',
        transition: 'background .1s',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div
          style={{
            fontWeight: isUnread ? 700 : 600,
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
                background: conversation.colorCode || '#1f65e0',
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
                fontSize: 10,
                fontWeight: 600,
                padding: '1px 6px',
                lineHeight: '16px',
                textTransform: 'uppercase',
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
                color: isPinned ? '#1f65e0' : textSec,
                fontSize: 12,
              }}
            >
              {isPinned ? <PushpinFilled /> : <PushpinOutlined />}
            </button>
          )}
          {!isDiscussion && !!conversation.unreadCount && (
            <span
              style={{
                background: '#1f65e0',
                color: '#fff',
                borderRadius: 10,
                fontSize: 10,
                fontWeight: 700,
                padding: '1px 6px',
                lineHeight: '16px',
              }}
            >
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
