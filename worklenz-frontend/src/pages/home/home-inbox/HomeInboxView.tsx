import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { Button, Drawer, Flex, Tooltip, Typography } from '@/shared/antd-imports';
import { LockOutlined } from '@/shared/icons';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { themeWiseColor } from '@utils/themeWiseColor';
import { useAuthService } from '@/hooks/useAuth';
import { canUseFeature } from '@/utils/subscription-utils';
import { useClientPortalRealtimeSync } from '@/hooks/useClientPortalRealtimeSync';
import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import { useAppSumoTracking } from '@/hooks/useAppSumoTracking';
import { AppSumoUpsellEvents } from '@/types/mixpanel-events.types';
import { useResponsive } from '@/hooks/useResponsive';
import { useGetDiscussionTargetsQuery } from '@/api/client-portal/portal-workflow-api';
import type { Thread } from '@/types/client-portal/v2';
import {
  useInboxConversations,
  InboxConversation,
  toThreadConversationId,
} from './hooks/useInboxConversations';
import ConversationList from './components/ConversationList';
import InboxThreadPanel from './components/InboxThreadPanel';
import PinnedMessagesPanel from './components/PinnedMessagesPanel';
import NewChatModal from './components/NewChatModal';
import { NewDiscussionModal } from '@/pages/client-portal/discussions/NewDiscussionModal';

export type { InboxCategory, InboxConversation } from './hooks/useInboxConversations';

type InboxTab = 'all' | 'projects' | 'clients';

const THREAD_PREFIX = 'thread:';

/** Subscribes to Client Portal realtime socket updates using the shared portal pattern. */
const ClientDiscussionsRealtimeSync: React.FC = () => {
  useClientPortalRealtimeSync();
  return null;
};

const HomeInboxView: React.FC = () => {
  const { t } = useTranslation('home-inbox');
  const [searchParams, setSearchParams] = useSearchParams();
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const dispatch = useAppDispatch();
  const { isDesktop } = useResponsive();
  // Below desktop this is a master-detail view — the list and thread can't
  // both fit, so only one pane shows at a time (mirrors Slack/Gmail mobile).
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const authService = useAuthService();
  const currentSession = useMemo(() => authService.getCurrentSession(), [authService]);
  const hasBusinessAccess = canUseFeature(currentSession, 'client_portal_chats');
  const { trackAppSumoEvent } = useAppSumoTracking();
  const isAppSumoUser = String(currentSession?.subscription_type || '').toLowerCase().includes('appsumo');
  const threadParam = searchParams.get('thread');
  const [activeTab, setActiveTab] = useState<InboxTab>(threadParam ? 'clients' : 'all');
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newDiscussionOpen, setNewDiscussionOpen] = useState(false);
  const [pinnedPanelOpen, setPinnedPanelOpen] = useState(false);

  const targetsQuery = useGetDiscussionTargetsQuery(undefined, { skip: !hasBusinessAccess });
  const hasDiscussionTargets = (targetsQuery.data?.body?.clients?.length ?? 0) > 0;
  // Server scopes discussion targets to what Owners, Admins, account owners and project members may message.
  const canMessageClients = hasBusinessAccess && hasDiscussionTargets;

  const border = themeWiseColor('#ebecef', '#272a32', themeMode);

  // The pinned panel renders as a persistent third column on desktop and a
  // full-screen Drawer on mobile — closing it on breakpoint changes prevents
  // a panel left open on desktop from popping the Drawer open over the list
  // pane after resizing down to mobile width.
  useEffect(() => {
    setPinnedPanelOpen(false);
  }, [isDesktop]);

  const {
    projectConversations,
    clientConversations,
    legacyClientConversations,
    allConversations,
    projectBadge,
    clientBadge,
    loading,
    projectsLoading,
    clientsLoading,
    threadsError,
    refetchThreads,
    search,
    setSearch,
    pinnedIds,
    togglePin,
    selectedId,
    setSelectedId,
    selectConversation,
    openProjectConversation,
  } = useInboxConversations({ hasClientAccess: hasBusinessAccess });

  // Deep link: ?thread=<id> switches to Clients and opens that thread (even if not in the loaded page).
  const lastHandledThreadParamRef = useRef<string | null>(null);
  useEffect(() => {
    if (!threadParam) {
      lastHandledThreadParamRef.current = null;
      return;
    }
    if (lastHandledThreadParamRef.current === threadParam) return;
    lastHandledThreadParamRef.current = threadParam;
    setActiveTab('clients');
    if (hasBusinessAccess) {
      setSelectedId(toThreadConversationId(threadParam));
      if (!isDesktop) setMobileShowDetail(true);
    }
  }, [threadParam, hasBusinessAccess, isDesktop, setSelectedId]);

  const updateThreadParam = useCallback(
    (threadId: string | null) => {
      lastHandledThreadParamRef.current = threadId;
      const next = new URLSearchParams(searchParams);
      if (threadId) {
        if (next.get('thread') === threadId) return;
        next.set('thread', threadId);
      } else {
        if (!next.has('thread')) return;
        next.delete('thread');
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  // Client chat is a Business-plan feature — keep it out of every list (not
  // just the "Clients" tab) so a gated user can't reach it via "All" either.
  const effectiveClientConversations = hasBusinessAccess ? clientConversations : [];
  const effectiveLegacyClientChats = hasBusinessAccess ? legacyClientConversations : [];
  const effectiveAllConversations = hasBusinessAccess ? allConversations : projectConversations;
  const effectiveClientBadge = hasBusinessAccess ? clientBadge : 0;
  const isClientsTabLocked = activeTab === 'clients' && !hasBusinessAccess;

  const visibleConversations = useMemo(() => {
    if (activeTab === 'projects') return projectConversations;
    if (activeTab === 'clients') return effectiveClientConversations;
    return effectiveAllConversations;
  }, [activeTab, effectiveAllConversations, projectConversations, effectiveClientConversations]);

  const selectedThreadId = selectedId?.startsWith(THREAD_PREFIX)
    ? selectedId.slice(THREAD_PREFIX.length)
    : null;

  const selected: InboxConversation | null =
    effectiveAllConversations.find(c => c.id === selectedId) ||
    effectiveLegacyClientChats.find(c => c.id === selectedId) ||
    (hasBusinessAccess && selectedThreadId
      ? {
          id: toThreadConversationId(selectedThreadId),
          category: 'client',
          clientKind: 'discussion',
          threadId: selectedThreadId,
          name: '',
          chats_data: [],
          status: 'read',
        }
      : null) ||
    // Opening a discussion marks it read, so only a click or a link opens one.
    visibleConversations.find(c => c.clientKind !== 'discussion') ||
    null;

  const showPinnedPanel = pinnedPanelOpen && selected?.category === 'project';

  useEffect(() => {
    if (isClientsTabLocked && isAppSumoUser) {
      trackAppSumoEvent(AppSumoUpsellEvents.UPGRADE_PROMPT_SHOWN, { feature: 'client_chat_inbox' });
    }
  }, [isClientsTabLocked, isAppSumoUser, trackAppSumoEvent]);

  const handleClientChatUpgradeClick = () => {
    if (isAppSumoUser) {
      trackAppSumoEvent(AppSumoUpsellEvents.UPGRADE_NOW_CLICKED, { feature: 'client_chat_inbox' });
    }
    dispatch(toggleUpgradeModal('home_inbox_view'));
  };

  const handleNewChatSelectProject = (project: { id: string; name?: string; colorCode?: string }) => {
    setNewChatOpen(false);
    setActiveTab('projects');
    updateThreadParam(null);
    openProjectConversation(project);
    if (!isDesktop) setMobileShowDetail(true);
  };

  const handleDiscussionCreated = useCallback(
    (thread: Thread) => {
      setNewDiscussionOpen(false);
      setActiveTab('clients');
      setSelectedId(toThreadConversationId(thread.id));
      updateThreadParam(thread.id);
      if (!isDesktop) setMobileShowDetail(true);
    },
    [isDesktop, setSelectedId, updateThreadParam]
  );

  const handleSelectConversation = (conversation: InboxConversation) => {
    selectConversation(conversation);
    if (conversation.category === 'client' && conversation.clientKind === 'discussion' && conversation.threadId) {
      updateThreadParam(conversation.threadId);
    } else {
      updateThreadParam(null);
    }
    if (!isDesktop) setMobileShowDetail(true);
  };

  const handleMobileBack = () => {
    setMobileShowDetail(false);
    if (threadParam) updateThreadParam(null);
  };

  const tabs: { key: InboxTab; label: string; badge: number }[] = [
    {
      key: 'all',
      label: t('tabs.all', { defaultValue: 'All' }),
      badge: projectBadge + effectiveClientBadge,
    },
    { key: 'projects', label: t('tabs.projects', { defaultValue: 'Projects' }), badge: projectBadge },
    { key: 'clients', label: t('tabs.clients', { defaultValue: 'Clients' }), badge: effectiveClientBadge },
  ];

  const tabBtn = (tab: { key: InboxTab; label: string; badge: number }, isLast: boolean) => {
    const isActive = activeTab === tab.key;
    const isLocked = tab.key === 'clients' && !hasBusinessAccess;
    const button = (
      <button
        key={tab.key}
        type="button"
        onClick={() => {
          setActiveTab(tab.key);
          if (tab.key !== 'clients' && threadParam) updateThreadParam(null);
          if (!isDesktop) setMobileShowDetail(false);
        }}
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 5,
          padding: '5px 12px',
          border: 'none',
          borderRight: isLast ? 'none' : `1px solid ${border}`,
          cursor: 'pointer',
          fontSize: 12,
          fontWeight: 500,
          background: isActive ? 'var(--wl-active)' : 'transparent',
          color: isActive ? 'var(--wl-text)' : undefined,
          transition: 'all .15s',
          whiteSpace: 'nowrap',
        }}
      >
        {tab.label}
        {isLocked && <LockOutlined style={{ fontSize: 11 }} />}
        {tab.badge > 0 && (
          <span
            style={{
              background: isActive ? 'rgba(255,255,255,.25)' : '#1f65e0',
              color: '#fff',
              borderRadius: 10,
              fontSize: 11,
              fontWeight: 700,
              padding: '1px 6px',
              lineHeight: '16px',
            }}
          >
            {tab.badge}
          </span>
        )}
      </button>
    );

    return isLocked ? (
      <Tooltip
        key={tab.key}
        title={t('clientsLockedTooltip', { defaultValue: 'Available on the Business plan' })}
      >
        {button}
      </Tooltip>
    ) : (
      button
    );
  };

  return (
    <div
      style={{
        padding: 24,
        height: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {hasBusinessAccess && <ClientDiscussionsRealtimeSync />}

      <div style={{ marginBottom: 20, flexShrink: 0 }}>
        <Typography.Title level={3} style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
          {t('title', { defaultValue: 'Inbox' })}
        </Typography.Title>
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          {t('subtitle', { defaultValue: 'All messages across teams & projects' })}
        </Typography.Text>
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: isDesktop ? 'row' : 'column',
          flex: 1,
          minHeight: 0,
          border: `1px solid ${border}`,
          borderRadius: 10,
          overflow: 'hidden',
        }}
      >
        {/* Sidebar — on mobile this pane and the chat panel below are mutually
            exclusive (mobileShowDetail), since a 320px list + thread can't
            both fit a phone width; only one shows at a time. */}
        {(isDesktop || !mobileShowDetail) && (
          <div
            style={{
              width: isDesktop ? 320 : '100%',
              flexShrink: 0,
              borderRight: isDesktop ? `1px solid ${border}` : 'none',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                flexShrink: 0,
                margin: '8px 10px',
                display: 'flex',
                width: 'calc(100% - 20px)',
                border: `1px solid ${border}`,
                borderRadius: 7,
                overflow: 'hidden',
              }}
            >
              {tabs.map((tab, i) => tabBtn(tab, i === tabs.length - 1))}
            </div>

            {isClientsTabLocked ? (
              <Flex
                vertical
                align="center"
                justify="center"
                gap={8}
                style={{ flex: 1, padding: 24, textAlign: 'center' }}
              >
                <LockOutlined style={{ fontSize: 20, color: '#c1c4cc' }} />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('clientChatLockedBody', {
                    defaultValue:
                      'Chat with your clients directly from the Inbox is available on the Business plan.',
                  })}
                </Typography.Text>
              </Flex>
            ) : (
              <ConversationList
                conversations={visibleConversations}
                secondaryGroup={
                  activeTab === 'clients' && effectiveLegacyClientChats.length > 0
                    ? {
                        label: t('olderChats', { defaultValue: 'Older chats' }),
                        conversations: effectiveLegacyClientChats,
                      }
                    : undefined
                }
                selectedId={selected?.id || null}
                pinnedIds={pinnedIds}
                loading={
                  activeTab === 'clients'
                    ? clientsLoading
                    : activeTab === 'projects'
                      ? projectsLoading
                      : loading
                }
                errorMessage={
                  activeTab !== 'clients'
                    ? undefined
                    : threadsError
                      ? t('discussionsLoadFailed', { defaultValue: 'Could not load client discussions.' })
                      : targetsQuery.isError
                        ? t('targetsLoadFailed', { defaultValue: 'Could not load available clients and projects.' })
                        : undefined
                }
                onRetry={() => {
                  if (threadsError) void refetchThreads();
                  if (targetsQuery.isError) void targetsQuery.refetch();
                }}
                search={search}
                showCategoryTag={activeTab === 'all'}
                onSearchChange={setSearch}
                onSelect={handleSelectConversation}
                onTogglePin={togglePin}
                onNewChat={
                  activeTab === 'clients'
                    ? canMessageClients
                      ? () => setNewDiscussionOpen(true)
                      : undefined
                    : () => setNewChatOpen(true)
                }
              />
            )}
          </div>
        )}

        {/* Main chat panel */}
        {(isDesktop || mobileShowDetail) && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}>
            {isClientsTabLocked ? (
              <Flex
                vertical
                align="center"
                justify="center"
                gap={12}
                style={{ flex: 1, padding: 32, textAlign: 'center' }}
              >
                <LockOutlined style={{ fontSize: 32, color: '#c1c4cc' }} />
                <Typography.Text strong style={{ fontSize: 16 }}>
                  {t('clientChatLockedTitle', { defaultValue: 'Client Chat Locked' })}
                </Typography.Text>
                <Typography.Text type="secondary" style={{ maxWidth: 360 }}>
                  {t('clientChatLockedBody', {
                    defaultValue:
                      'Chat with your clients directly from the Inbox is available on the Business plan.',
                  })}
                </Typography.Text>
                <Button type="primary" onClick={handleClientChatUpgradeClick}>
                  {t('upgradeNow', { defaultValue: 'Upgrade Now' })}
                </Button>
              </Flex>
            ) : (
              <InboxThreadPanel
                selected={selected}
                pinnedPanelOpen={showPinnedPanel}
                onTogglePinnedPanel={() => setPinnedPanelOpen(open => !open)}
                onBack={!isDesktop ? handleMobileBack : undefined}
                onDiscussionCreated={handleDiscussionCreated}
              />
            )}
          </div>
        )}

        {/* Pinned messages — a persistent third column on desktop; on mobile
            (no room for a third pane) it becomes a full-screen overlay instead. */}
        {showPinnedPanel && selected && isDesktop && (
          <PinnedMessagesPanel projectId={selected.id} onClose={() => setPinnedPanelOpen(false)} />
        )}
      </div>

      {!isDesktop && (
        <Drawer
          open={showPinnedPanel && !!selected}
          placement="right"
          width="100%"
          closable={false}
          styles={{ body: { padding: 0 } }}
          onClose={() => setPinnedPanelOpen(false)}
        >
          {selected && (
            <PinnedMessagesPanel projectId={selected.id} onClose={() => setPinnedPanelOpen(false)} />
          )}
        </Drawer>
      )}

      <NewChatModal
        open={newChatOpen}
        mode="project"
        existingConversationIds={projectConversations.map(c => c.id)}
        onSelectProject={handleNewChatSelectProject}
        onStartClientDiscussion={() => {
          setNewChatOpen(false);
          setNewDiscussionOpen(true);
        }}
        onClose={() => setNewChatOpen(false)}
      />

      {newDiscussionOpen && (
        <NewDiscussionModal
          onClose={() => setNewDiscussionOpen(false)}
          onCreated={handleDiscussionCreated}
        />
      )}
    </div>
  );
};

export default HomeInboxView;
