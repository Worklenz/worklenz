import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Flex, Input, Spin, Typography, theme } from '@/shared/antd-imports';
import { DownOutlined, PlusOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import { useAppSelector } from '@/hooks/useAppSelector';
import { themeWiseColor } from '@utils/themeWiseColor';
import { InboxConversation } from '../hooks/useInboxConversations';
import ConversationListItem from './ConversationListItem';

interface SecondaryConversationGroup {
  label: string;
  conversations: InboxConversation[];
}

interface ConversationListProps {
  conversations: InboxConversation[];
  secondaryGroup?: SecondaryConversationGroup;
  selectedId: string | null;
  pinnedIds: string[];
  loading: boolean;
  errorMessage?: string;
  onRetry?: () => void;
  search: string;
  showCategoryTag?: boolean;
  onSearchChange: (value: string) => void;
  onSelect: (conversation: InboxConversation) => void;
  onTogglePin: (conversationId: string) => void;
  /** Left out when this person can't start a conversation from this tab. */
  onNewChat?: () => void;
}

const ConversationList: React.FC<ConversationListProps> = ({
  conversations,
  secondaryGroup,
  selectedId,
  pinnedIds,
  loading,
  errorMessage,
  onRetry,
  search,
  showCategoryTag,
  onSearchChange,
  onSelect,
  onTogglePin,
  onNewChat,
}) => {
  const { t } = useTranslation('home-inbox');
  const { token } = theme.useToken();
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const [secondaryExpanded, setSecondaryExpanded] = useState(false);

  const hasSecondary = Boolean(secondaryGroup && secondaryGroup.conversations.length > 0);

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <Flex gap={6} style={{ flexShrink: 0, padding: '4px 10px 10px' }}>
        <Input
          placeholder={t('searchPlaceholder', { defaultValue: 'Search chats' })}
          prefix={
            <SearchOutlined style={{ color: themeWiseColor('#b5bac5', '#636873', themeMode) }} />
          }
          value={search}
          onChange={e => onSearchChange(e.target.value)}
          allowClear
          size="small"
          style={{
            borderRadius: 8,
            backgroundColor: themeWiseColor('#f9fafb', '#191b21', themeMode),
          }}
        />
        {onNewChat && (
          <Button
            size="small"
            type="primary"
            icon={<PlusOutlined />}
            onClick={onNewChat}
            title={t('newChat', { defaultValue: 'New chat' })}
            aria-label={t('newChat', { defaultValue: 'New chat' })}
          />
        )}
      </Flex>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {loading ? (
          <Flex align="center" justify="center" style={{ padding: 24 }}>
            <Spin />
          </Flex>
        ) : (
          <>
            {errorMessage && (
              <Alert
                type="error"
                showIcon
                style={{ margin: 10 }}
                message={errorMessage}
                action={
                  onRetry ? (
                    <Button size="small" onClick={onRetry}>
                      {t('retry', { defaultValue: 'Retry' })}
                    </Button>
                  ) : undefined
                }
              />
            )}
            {conversations.length === 0 ? (
              !errorMessage && !hasSecondary && (
                <Flex vertical align="center" justify="center" gap={10} style={{ padding: 24, textAlign: 'center' }}>
                  {search ? (
                    <>
                      <Typography.Text type="secondary">
                        {t('noConversations', { defaultValue: 'No conversations found' })}
                      </Typography.Text>
                      <Button size="small" onClick={() => onSearchChange('')}>
                        {t('clearSearch', { defaultValue: 'Clear search' })}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Typography.Text strong>
                        {t('noConversationsYet', { defaultValue: 'No conversations yet' })}
                      </Typography.Text>
                      {onNewChat && (
                        <>
                          <Typography.Text type="secondary" style={{ fontSize: 12, maxWidth: 220 }}>
                            {t('startFirstChat', {
                              defaultValue: 'Start a conversation with a project or client to see it here.',
                            })}
                          </Typography.Text>
                          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={onNewChat}>
                            {t('newChat', { defaultValue: 'New chat' })}
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </Flex>
              )
            ) : (
              conversations.map(conversation => (
                <ConversationListItem
                  key={conversation.id}
                  conversation={conversation}
                  isActive={selectedId === conversation.id}
                  isPinned={pinnedIds.includes(conversation.id)}
                  showCategoryTag={showCategoryTag}
                  onClick={() => onSelect(conversation)}
                  onTogglePin={() => onTogglePin(conversation.id)}
                />
              ))
            )}

            {hasSecondary && secondaryGroup && (
              <section
                aria-label={secondaryGroup.label}
                style={{
                  borderTop: `1px solid ${token.colorBorderSecondary}`,
                  marginTop: 4,
                }}
              >
                <button
                  type="button"
                  aria-expanded={secondaryExpanded}
                  onClick={() => setSecondaryExpanded(prev => !prev)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '10px 14px',
                    border: 'none',
                    borderBottom: `1px solid ${token.colorBorderSecondary}`,
                    background: token.colorFillQuaternary,
                    color: token.colorTextSecondary,
                    cursor: 'pointer',
                    fontSize: 12,
                    fontWeight: 600,
                    textAlign: 'left',
                  }}
                >
                  {secondaryExpanded ? (
                    <DownOutlined aria-hidden style={{ fontSize: 10 }} />
                  ) : (
                    <RightOutlined aria-hidden style={{ fontSize: 10 }} />
                  )}
                  <span style={{ flex: 1 }}>{secondaryGroup.label}</span>
                  <span style={{ fontWeight: 500 }}>{secondaryGroup.conversations.length}</span>
                </button>
                {secondaryExpanded &&
                  secondaryGroup.conversations.map(conversation => (
                    <ConversationListItem
                      key={conversation.id}
                      conversation={conversation}
                      isActive={selectedId === conversation.id}
                      isPinned={pinnedIds.includes(conversation.id)}
                      onClick={() => onSelect(conversation)}
                      onTogglePin={() => onTogglePin(conversation.id)}
                    />
                  ))}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default ConversationList;
