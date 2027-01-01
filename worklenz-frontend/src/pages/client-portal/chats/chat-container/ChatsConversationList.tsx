import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Flex, Input, Typography } from '@/shared/antd-imports';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import CustomAvatar from '@components/CustomAvatar';
import { useAppSelector } from '@/hooks/useAppSelector';
import { themeWiseColor } from '@utils/themeWiseColor';
import type { ClientPortalChatConversation } from '@/api/client-portal/client-portal-api';
import { formatTime } from '@/pages/home/home-inbox/components/ConversationListItem';
import {
  ChatDotTone,
  ChatStatusTag,
  filterChatConversations,
  getChatDotTone,
  getChatStatusTag,
} from '../chats-helpers';
import { decodeHtmlEntities } from '@/utils/html-entities';

interface ChatsConversationListProps {
  conversations: ClientPortalChatConversation[];
  selectedId: string | null;
  onSelect: (conversation: ClientPortalChatConversation) => void;
  onNewChat: () => void;
}

export const ChatsConversationList: React.FC<ChatsConversationListProps> = ({
  conversations,
  selectedId,
  onSelect,
  onNewChat,
}) => {
  const { t } = useTranslation('client-portal-chats');
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const [query, setQuery] = useState('');

  const visible = filterChatConversations(conversations, query);

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <Flex gap={6} style={{ flexShrink: 0, padding: '10px 10px' }}>
        <Input
          placeholder={t('searchChats', { defaultValue: 'Search chats' })}
          aria-label={t('searchChats', { defaultValue: 'Search chats' })}
          prefix={
            <SearchOutlined style={{ color: themeWiseColor('#b5bac5', '#636873', themeMode) }} />
          }
          value={query}
          onChange={e => setQuery(e.target.value)}
          allowClear
          size="small"
          style={{
            borderRadius: 8,
            backgroundColor: themeWiseColor('#f9fafb', '#191b21', themeMode),
          }}
        />
        <Button
          size="small"
          type="primary"
          icon={<PlusOutlined />}
          onClick={onNewChat}
          title={t('newChatTitle', { defaultValue: 'New chat' })}
          aria-label={t('newChatTitle', { defaultValue: 'New chat' })}
        />
      </Flex>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {visible.length === 0 ? (
          <Flex vertical align="center" justify="center" gap={10} style={{ padding: 24, textAlign: 'center' }}>
            {query ? (
              <>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('noChatsMatch', {
                    query,
                    defaultValue: 'No chats match "{{query}}".',
                  })}
                </Typography.Text>
                <Button size="small" onClick={() => setQuery('')}>
                  {t('clearSearch', { defaultValue: 'Clear search' })}
                </Button>
              </>
            ) : (
              <Typography.Text type="secondary" style={{ fontSize: 12, maxWidth: 240 }}>
                {t('noChatsAvailable', {
                  defaultValue:
                    'Clients with at least one project appear here so you can message them.',
                })}
              </Typography.Text>
            )}
          </Flex>
        ) : (
          visible.map(conversation => (
            <ChatsConversationListItem
              key={conversation.id}
              conversation={conversation}
              isActive={selectedId === conversation.id}
              onClick={() => onSelect(conversation)}
            />
          ))
        )}
      </div>
    </div>
  );
};

interface ChatsConversationListItemProps {
  conversation: ClientPortalChatConversation;
  isActive: boolean;
  onClick: () => void;
}

const ChatsConversationListItem: React.FC<ChatsConversationListItemProps> = ({
  conversation,
  isActive,
  onClick,
}) => {
  const { t } = useTranslation('client-portal-chats');
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const [hovered, setHovered] = useState(false);

  const border = themeWiseColor('#e6e8ec', '#2b2e38', themeMode);
  const hoverBg = themeWiseColor('rgba(0,0,0,.04)', 'rgba(255,255,255,.06)', themeMode);
  const textSec = themeWiseColor('rgba(0,0,0,.45)', 'rgba(255,255,255,.45)', themeMode);

  const dotColors: Record<ChatDotTone, string> = {
    unread: '#e5484d',
    active: '#1f65e0',
    none: 'transparent',
  };
  const tagColors: Record<ChatStatusTag, { background: string; color: string }> = {
    active: { background: 'rgba(43,154,102,.12)', color: '#2b9a66' },
    expired: { background: 'rgba(229,72,77,.12)', color: '#e5484d' },
    invited: {
      background: 'rgba(224,154,23,.12)',
      color: themeWiseColor('#c7620f', '#e09a17', themeMode),
    },
  };
  const tagLabels: Record<ChatStatusTag, string> = {
    active: t('statusActive', { defaultValue: 'Active' }),
    expired: t('statusExpired', { defaultValue: 'Expired' }),
    invited: t('statusInvited', { defaultValue: 'Invited' }),
  };

  const tag = getChatStatusTag(conversation);
  const hasMessages = !!conversation.lastMessage;
  const decodedName = decodeHtmlEntities(conversation.name);
  const sender =
    conversation.lastSenderType === 'team_member'
      ? t('youText', { defaultValue: 'You' })
      : conversation.lastSenderName || decodedName;
  const time = formatTime(
    conversation.lastMessageAt ?? undefined,
    t('yesterday', { defaultValue: 'Yesterday' })
  );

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
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        padding: '12px 14px',
        cursor: 'pointer',
        borderBottom: `1px solid ${border}`,
        background: isActive || hovered ? hoverBg : 'transparent',
        transition: 'background .1s',
      }}
    >
      <span
        aria-hidden
        style={{
          width: 8,
          height: 8,
          minWidth: 8,
          borderRadius: '50%',
          marginTop: 7,
          background: dotColors[getChatDotTone(conversation)],
        }}
      />
      <CustomAvatar avatarName={decodedName || '?'} size={30} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <Flex align="center" justify="space-between" gap={6}>
          <span
            style={{
              fontWeight: 600,
              fontSize: 13,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {decodedName}
          </span>
          {tag && (
            <span
              style={{
                ...tagColors[tag],
                borderRadius: 4,
                fontSize: 10,
                fontWeight: 600,
                padding: '1px 6px',
                lineHeight: '16px',
                textTransform: 'uppercase',
                flexShrink: 0,
              }}
            >
              {tagLabels[tag]}
            </span>
          )}
        </Flex>
        <div style={{ fontSize: 11, color: textSec, marginTop: 2 }}>
          {hasMessages
            ? `${sender}${time ? ` · ${time}` : ''}`
            : t('noMessagesYet', { defaultValue: 'No messages yet' })}
        </div>
        <div
          style={{
            fontSize: 12,
            color: textSec,
            marginTop: 3,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontWeight: conversation.unreadCount ? 600 : 400,
          }}
        >
          {hasMessages
            ? conversation.lastMessage
            : t('sayHello', { defaultValue: 'Say hello to get started.' })}
        </div>
      </div>
    </div>
  );
};
