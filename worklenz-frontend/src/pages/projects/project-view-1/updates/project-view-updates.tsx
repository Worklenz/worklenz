import { MessageOutlined } from '@/shared/icons';
import { EmptyState } from '@/components/EmptyState';
import { SkeletonRows } from '@/components/SkeletonRows';
import {
  Button,
  Card,
    Flex,
  Popconfirm,
  Space,
    theme,
  Tooltip,
  Input,
  message,
  Typography,
  Popover,
} from '@/shared/antd-imports';
import {
  EditOutlined,
  DeleteOutlined,
  RollbackOutlined,
  CheckSquareOutlined,
  PushpinOutlined,
  PushpinFilled,
  CloseOutlined,
  PaperClipOutlined,
} from '@/shared/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '@/app/store';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import {
  getProjectComments,
  createProjectComment,
  deleteProjectComment,
  addReactionToComment,
  updateCommentAfterEdit,
  markCommentDeleted,
  updateCommentPinState,
} from '@/features/projects/singleProject/updates/updatesSlice';
import {
  setSelectedTaskId,
  setShowTaskDrawer,
  fetchTask,
} from '@/features/task-drawer/task-drawer.slice';
import { setProjectId } from '@/features/project/project.slice';
import { IProjectUpdateCommentViewModel } from '@/types/project/project.types';
import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import { useAppSumoTracking } from '@/hooks/useAppSumoTracking';
import { AppSumoUpsellEvents } from '@/types/mixpanel-events.types';
import { getAllProjectMembers } from '@/features/projects/singleProject/members/projectMembersSlice';
import { projectCommentsApiService } from '@/api/projects/comments/project-comments.api.service';
import { useAuthService } from '@/hooks/useAuth';
import SingleAvatar from '@/components/common/single-avatar/single-avatar';
import { hasBusinessFeatureAccess } from '@/utils/subscription-utils';
import { RichCommentEditor, RichCommentChange, MentionMemberOption } from '@/components/common/rich-comment-editor';
import { formatDateForSeparator, isDifferentDay } from '@/utils/chatDateFormat';
import { fromNow } from '@/utils/dateUtils';
import { themeWiseColor } from '@utils/themeWiseColor';
import '@/styles/chat-thread.css';
import './project-view-updates.css';

dayjs.extend(relativeTime);

const { useToken } = theme;

const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🎉', '🔥'];

/**
 * Escapes plain text string into safe HTML entities using DOM textContent assignment.
 *
 * @param text - Plain text string to escape
 * @returns Escaped HTML string
 */
const escapeHtml = (text: string) => {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
};

/**
 * Wraps bare http(s) URLs that appear as plain text in anchor tags so they render as
 * clickable links. Walks text nodes only, leaving existing <a> tags and mention spans untouched.
 *
 * @param html - HTML content string
 * @returns HTML string with text URLs converted to clickable links
 */
const autoLinkUrls = (html: string) => {
  if (!html || !/https?:\/\//i.test(html)) return html;
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if ((node.parentElement as HTMLElement)?.closest('a')) continue;
    if (/https?:\/\//i.test(node.nodeValue || '')) targets.push(node as Text);
  }
  targets.forEach(textNode => {
    const text = textNode.nodeValue || '';
    const frag = doc.createDocumentFragment();
    const re = /https?:\/\/[^\s<>"]+/gi;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text))) {
      const url = match[0].replace(/[.,;:!?)]+$/, '');
      if (match.index > lastIndex) {
        frag.appendChild(doc.createTextNode(text.slice(lastIndex, match.index)));
      }
      const a = doc.createElement('a');
      a.setAttribute('href', url);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      a.textContent = url;
      frag.appendChild(a);
      lastIndex = match.index + url.length;
    }
    if (lastIndex < text.length) frag.appendChild(doc.createTextNode(text.slice(lastIndex)));
    textNode.parentNode?.replaceChild(frag, textNode);
  });
  return doc.body.innerHTML;
};

interface ProjectViewUpdatesProps {
  // Overrides the route param - lets this feed be embedded outside the
  // project page (e.g. the Home > Inbox "Projects" tab).
  projectId?: string;
  // Fills the parent container instead of sizing against the viewport.
  fullHeight?: boolean;
}

/**
 * Project updates conversation for posting rich comments, mentioning colleagues,
 * attaching files, adding reactions, and editing comments in real time.
 *
 * @param props - Optional projectId override and fullHeight layout flag
 * @returns The rendered project updates thread component
 */
const ProjectViewUpdates = ({ projectId: projectIdProp, fullHeight }: ProjectViewUpdatesProps = {}) => {
  const { projectId: routeProjectId } = useParams<{ projectId: string }>();
  const projectId = projectIdProp || routeProjectId;
  const dispatch = useAppDispatch();
  const { socket } = useSocket();
  const { t, i18n } = useTranslation('project-view-updates');
  const { token } = useToken();
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const authService = useAuthService();
  const currentSession = useMemo(() => authService.getCurrentSession(), [authService]);
  const hasBusinessAccess = hasBusinessFeatureAccess(currentSession);
  const { trackAppSumoEvent } = useAppSumoTracking();
  const isAppSumoUser = String(currentSession?.subscription_type || '').toLowerCase().includes('appsumo');

  const listRef = useRef<HTMLDivElement>(null);

  const { updatesList, loading } = useAppSelector(state => state.updatesReducer);
  const user = useAppSelector(state => state.userReducer);
  const projectMembers = useAppSelector(state => state.projectMemberReducer.currentMembersList);

  const [submitting, setSubmitting] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [commentValue, setCommentValue] = useState('');
  const [selectedMembers, setSelectedMembers] = useState<
    { id: string; team_member_id: string; name: string; user_id?: string }[]
  >([]);

  const [editSelectedMembers, setEditSelectedMembers] = useState<
    { id: string; team_member_id: string; name: string; user_id?: string }[]
  >([]);

  const [replyTo, setReplyTo] = useState<IProjectUpdateCommentViewModel | null>(null);

  // Plain-text version of a comment (mentions substituted, tags stripped) —
  // used for reply snippets and convert-to-task titles.
  const toPlainText = useCallback((item: IProjectUpdateCommentViewModel) => {
    const div = document.createElement('div');
    div.innerHTML = (item.content || '').replace(/<br\s*\/?>/gi, ' ');
    let text = div.textContent || div.innerText || '';
    (item.mentions || []).forEach((mention: any, index: number) => {
      const name = mention?.user_name || mention?.name;
      if (!name) return;
      text = text.replace(new RegExp(`\\{${index}\\}`, 'g'), `@${name}`);
    });
    return text.replace(/\s+/g, ' ').trim();
  }, []);

  useEffect(() => {
    if (projectId) {
      dispatch(getProjectComments(projectId));
      dispatch(getAllProjectMembers(projectId));
      // Opening the conversation clears its unread badge (Inbox + project tab)
      projectCommentsApiService.markConversationRead(projectId).catch(() => { });
    }
  }, [projectId, dispatch]);

  useEffect(() => {
    if (!socket || !projectId) return;

    const handleNewComment = (payload: any) => {
      if (!payload) return;
      // Enriched payloads carry the project id — skip other projects' events
      if (typeof payload === 'object' && payload.project_id && payload.project_id !== projectId) {
        return;
      }
      dispatch(getProjectComments(projectId));
      if (document.visibilityState === 'visible') {
        projectCommentsApiService.markConversationRead(projectId).catch(() => { });
      }
    };

    const handleReactionAdded = (data: any) => {
      dispatch(
        addReactionToComment({
          comment_id: data.comment_id,
          reactions: data.reactions,
        })
      );
    };

    const handleReactionRemoved = (data: any) => {
      dispatch(
        addReactionToComment({
          comment_id: data.comment_id,
          reactions: data.reactions,
        })
      );
    };

    const handleCommentEdited = (data: any) => {
      dispatch(updateCommentAfterEdit(data));
    };

    const handleCommentDeleted = (data: any) => {
      if (data?.project_id && data.project_id !== projectId) return;
      if (data?.comment_id) dispatch(markCommentDeleted(data.comment_id));
    };

    const handlePinChanged = (data: any) => {
      if (data?.project_id && data.project_id !== projectId) return;
      if (data?.comment_id) dispatch(updateCommentPinState(data));
    };

    const eventName = SocketEvents.NEW_PROJECT_COMMENT_RECEIVED.toString();
    socket.on(eventName, handleNewComment);
    socket.on(SocketEvents.PROJECT_COMMENT_REACTION_ADDED.toString(), handleReactionAdded);
    socket.on(SocketEvents.PROJECT_COMMENT_REACTION_REMOVED.toString(), handleReactionRemoved);
    socket.on(SocketEvents.PROJECT_COMMENT_EDITED.toString(), handleCommentEdited);
    socket.on(SocketEvents.PROJECT_COMMENT_DELETED.toString(), handleCommentDeleted);
    socket.on(SocketEvents.PROJECT_COMMENT_PIN_CHANGED.toString(), handlePinChanged);

    return () => {
      socket.off(eventName, handleNewComment);
      socket.off(SocketEvents.PROJECT_COMMENT_REACTION_ADDED.toString(), handleReactionAdded);
      socket.off(SocketEvents.PROJECT_COMMENT_REACTION_REMOVED.toString(), handleReactionRemoved);
      socket.off(SocketEvents.PROJECT_COMMENT_EDITED.toString(), handleCommentEdited);
      socket.off(SocketEvents.PROJECT_COMMENT_DELETED.toString(), handleCommentDeleted);
      socket.off(SocketEvents.PROJECT_COMMENT_PIN_CHANGED.toString(), handlePinChanged);
    };
  }, [socket, projectId, dispatch]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [updatesList]);

  const mentionMemberOptions: MentionMemberOption[] = useMemo(
    () =>
      projectMembers
        .filter(member => member.name && member.user_id)
        .map(member => ({
          id: member.user_id!,
          name: member.name!,
          avatar_url: member.avatar_url,
        })),
    [projectMembers]
  );

  const memberSelectHandler = useCallback(
    (member: any) => {
      if (!member?.value || !member?.key) return;

      const selectedMember = projectMembers.find(m => m.user_id === member.key);

      if (!selectedMember || !selectedMember.user_id) return;

      const mentionObject = {
        id: selectedMember.user_id!,
        team_member_id: selectedMember.id!,
        name: selectedMember.name!,
        user_id: selectedMember.user_id!,
      };

      setSelectedMembers(prev => {
        if (prev.some(m => m.id === selectedMember.user_id)) {
          return prev;
        }
        return [...prev, mentionObject];
      });
    },
    [projectMembers]
  );

  const handleCommentChange = useCallback((value: string) => {
    setCommentValue(value);
  }, []);

  const isSubmittingRef = useRef(false);

  const onFinish = async () => {
    if (!projectId || !commentValue?.trim()) return;
    if (isSubmittingRef.current) return; // ← prevents double fire
    isSubmittingRef.current = true;


    setSubmitting(true);

    try {
      const uniqueMentions = Array.from(
        new Map(selectedMembers.map(member => [member.id, member])).values()
      );

      const validMentions = uniqueMentions.filter(
        mention => mention.id && mention.user_id && mention.name
      );

      if (validMentions.length !== uniqueMentions.length) {
        message.warning('Some invalid mentions were removed');
      }

      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const mentionsWithValidUUIDs = validMentions.filter(mention => uuidRegex.test(mention.id));

      if (mentionsWithValidUUIDs.length !== validMentions.length) {
        message.error('Some mentions have invalid user IDs and were removed');
      }

      await dispatch(
        createProjectComment({
          project_id: projectId,
          content: commentValue.trim(),
          mentions: mentionsWithValidUUIDs,
          reply_to_id: replyTo?.id,
          reply_to_preview: replyTo
            ? {
              id: replyTo.id,
              author_name: replyTo.created_by,
              content_snippet: toPlainText(replyTo).slice(0, 150),
              is_deleted: false,
            }
            : undefined,
        })
      ).unwrap();

      setCommentValue('');
      setSelectedMembers([]);
      setReplyTo(null);

      setTimeout(() => {
        if (listRef.current) {
          listRef.current.scrollTop = listRef.current.scrollHeight;
        }
      }, 100);
    } catch (error: any) {
      if (
        error?.message?.includes('foreign_key_violation') ||
        error?.message?.includes('informed_by')
      ) {
        message.error('Failed to send comment: Invalid user reference. Please try again.');
      } else {
        message.error(t('commentError', { defaultValue: 'Failed to send comment' }));
      }
    } finally {
      setSubmitting(false);
      isSubmittingRef.current = false;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      if (commentValue?.trim() && !submitting) {
        onFinish();
      }
    }
  };

  const handleDelete = async (commentId: string) => {
    if (!commentId) return;
    try {
      await dispatch(deleteProjectComment(commentId)).unwrap();
      message.success(t('deleteSuccess', { defaultValue: 'Comment deleted successfully' }));
    } catch (error) {
      message.error(t('deleteError', { defaultValue: 'Failed to delete comment' }));
    }
  };

  const handleReaction = async (commentId: string, emoji: string) => {
    try {
      await projectCommentsApiService.addReaction(commentId, emoji);
    } catch (error) {
      console.error('Failed to add reaction', error);
    }
  };

  const handleRemoveReaction = async (commentId: string, emoji: string) => {
    try {
      await projectCommentsApiService.removeReaction(commentId, emoji);
    } catch (error) {
      console.error('Failed to remove reaction', error);
    }
  };

  const handlePinToggle = async (item: IProjectUpdateCommentViewModel) => {
    if (!item.id || !projectId) return;
    try {
      const res = await projectCommentsApiService.setPinned(item.id, projectId, !item.pinned_at);
      if (res.done && res.body) {
        dispatch(updateCommentPinState(res.body));
      }
    } catch (error) {
      message.error(t('pinError', { defaultValue: 'Failed to update pin' }));
    }
  };

  const handleConvertToTask = (item: IProjectUpdateCommentViewModel) => {
    if (!socket || !projectId) return;
    const plain = toPlainText(item);
    // tasks.name is capped at 500 chars in the DB
    const name = plain.length > 500 ? `${plain.slice(0, 499)}…` : plain;
    if (!name) {
      message.warning(t('convertToTaskEmpty', { defaultValue: 'Message has no text to use as a task name' }));
      return;
    }

    const newTask = {
      name,
      project_id: projectId,
      reporter_id: currentSession?.id,
      team_id: currentSession?.team_id,
    };

    socket.emit(SocketEvents.QUICK_TASK.toString(), JSON.stringify(newTask));
    socket.once(
      SocketEvents.QUICK_TASK.toString(),
      (task: { id?: string; project_id?: string; error?: boolean; message?: string }) => {
        if (task?.error || !task?.id) {
          message.error(
            task?.message || t('convertToTaskError', { defaultValue: 'Failed to create task' })
          );
          return;
        }
        dispatch(setSelectedTaskId(task.id));
        dispatch(fetchTask({ taskId: task.id, projectId: task.project_id || projectId }));
        dispatch(setProjectId(task.project_id || projectId));
        dispatch(setShowTaskDrawer(true));
        message.success(t('convertToTaskSuccess', { defaultValue: 'Task created from message' }));
      }
    );
  };

  const handleEdit = async (commentId: string, originalContent: string) => {
    if (!editContent.trim()) return;
    if (editContent.trim() === originalContent.trim()) {
      setEditingCommentId(null);
      return;
    }

    try {
      let contentToSave = editContent;

      editSelectedMembers.forEach((member, index) => {
        contentToSave = contentToSave.replace(`@${member.name}`, `{${index}}`);
      });

      const response = await projectCommentsApiService.editComment(commentId, contentToSave);

      // Optimistically update the UI immediately
      if (response.done && response.body) {
        dispatch(
          updateCommentAfterEdit({
            comment_id: commentId,
            content: contentToSave,
            edited: true,
            edit_count: response.body.edit_count || 1,
            last_edited_at: new Date().toISOString(),
            last_edited_by_name:
              response.body.last_edited_by_name || user?.name || t('you', { defaultValue: 'You' }),
          })
        );
      }

      setEditingCommentId(null);
      setEditContent('');
      setEditSelectedMembers([]);

      message.success(t('editSuccess', { defaultValue: 'Comment updated successfully' }));
    } catch (error) {
      message.error(t('editError', { defaultValue: 'Failed to edit comment' }));
    }
  };

  /** Opens the inline editor with the existing HTML and normalizes supplied mention IDs. */
  // Saved comments store mentions as {0}, {1}; the editor needs mention markup to rebuild them.
  const restoreMentionSpans = (content: string, mentions?: any[]) => {
    if (!mentions?.length || !/\{\d+\}/.test(content)) return content;
    return mentions.reduce((acc: string, mention, index) => {
      const name = mention.user_name || mention.name;
      if (!name) return acc;
      return acc.replace(
        new RegExp(`\\{${index}\\}`, 'g'),
        `<span class="mentions">@${escapeHtml(name)}</span>`
      );
    }, content);
  };

  const startEdit = (commentId: string, content: string, mentions?: any[]) => {
    setEditingCommentId(commentId);
    setEditContent(restoreMentionSpans(content || '', mentions));

    if (mentions && mentions.length > 0) {
      setEditSelectedMembers(
        mentions.map(mention => ({
          id: mention.user_id || mention.id,
          team_member_id: mention.team_member_id || mention.id,
          name: mention.user_name || mention.name,
          user_id: mention.user_id || mention.id,
        }))
      );
    } else {
      setEditSelectedMembers([]);
    }
  };

  const processMentions = (content: string, mentions: any[]) => {
    let processedContent = content.replace(/\n/g, '<br/>');

    if (!mentions || mentions.length === 0) {
      return processedContent;
    }

    mentions.forEach((mention, index) => {
      const userName = mention.user_name || mention.name;
      if (!userName) return;

      const escapedName = escapeHtml(userName);

      // Normal saved format: {0}, {1}
      processedContent = processedContent.replace(
        new RegExp(`\\{${index}\\}`, 'g'),
        `<span class='mentions'>@${escapedName}</span>`
      );

      // Old edited format: @User Name saved as plain text
      processedContent = processedContent.replace(
        new RegExp(`@${userName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g'),
        `<span class='mentions'>@${escapedName}</span>`
      );
    });

    return processedContent;
  };

  const renderCommentContent = (htmlContent: string, mentions?: any[]) => {
    const processedContent = mentions ? processMentions(htmlContent, mentions) : htmlContent;

    return (
      <div
        className="rich-comment-rendered"
        dangerouslySetInnerHTML={{ __html: autoLinkUrls(processedContent) }}
      />
    );
  };

  const renderTimeSeparator = (date: string) => (
    <div className="comment-time-separator">
      <span
        style={{
          backgroundColor: token.colorBgContainer,
          color: token.colorTextTertiary,
        }}
      >
        {formatDateForSeparator(date, t, i18n.language)}
      </span>
    </div>
  );

  const shouldGroupWithPrevious = (currentIndex: number, list = updatesList) => {
    if (currentIndex === 0) return false;

    const current = list[currentIndex];
    const previous = list[currentIndex - 1];

    const isSameUser = current.user_id === previous.user_id;
    const timeDiff = dayjs(current.created_at).diff(dayjs(previous.created_at), 'minute');
    const isWithinTimeWindow = timeDiff < 2;

    return isSameUser && isWithinTimeWindow;
  };

  const ninetyDaysAgo = Date.now() - 90 * 24 * 60 * 60 * 1000;
  const visibleUpdates = hasBusinessAccess
    ? updatesList
    : updatesList.filter(item => {
      if (!item.created_at) return true;
      return new Date(item.created_at).getTime() >= ninetyDaysAgo;
    });
  const lockedUpdatesCount = hasBusinessAccess ? 0 : updatesList.length - visibleUpdates.length;
  const [isHistoryPopoverOpen, setIsHistoryPopoverOpen] = useState(false);

  return (
    <Card
      className={`project-view-updates theme-${themeMode}`}
      styles={{ body: { padding: 0, height: '100%', display: 'flex', flexDirection: 'column' } }}
      style={{ height: fullHeight ? '100%' : 'calc(var(--wl-pane-h) - 112px)' }}
    >
      <div
        className="updates-list-container"
        ref={listRef}
        style={{
          backgroundColor: token.colorBgContainer,
        }}
      >
        <div style={{ maxWidth: '900px', margin: '0 auto', width: '100%' }}>
          {loading && updatesList.length === 0 ? (
            <SkeletonRows rows={6} />
          ) : visibleUpdates.length === 0 ? (
            <EmptyState icon={<MessageOutlined />} title={t('emptyState')} />
          ) : (
            <div>
              {lockedUpdatesCount > 0 && (
                <Flex
                  align="center"
                  justify="space-between"
                  style={{ marginBottom: 12, paddingInline: 16 }}
                >
                  <span style={{ fontSize: 12, color: 'var(--wl-text-3)' }}>
                    {t('historyLockedBoundary', {
                      defaultValue: 'Chat history is limited to the last 90 days on this plan',
                    })}
                  </span>
                  <Popover
                    trigger="click"
                    open={isHistoryPopoverOpen}
                    onOpenChange={open => {
                      setIsHistoryPopoverOpen(open);
                      if (isAppSumoUser) {
                        trackAppSumoEvent(
                          open ? AppSumoUpsellEvents.UPGRADE_PROMPT_SHOWN : AppSumoUpsellEvents.UPGRADE_PROMPT_DISMISSED,
                          { feature: 'project_updates_history' }
                        );
                      }
                    }}
                    title={t('historyLockedTitle', { defaultValue: 'Chat History Locked' })}
                    content={
                      <Flex vertical gap={12} style={{ maxWidth: 280 }}>
                        <span>
                          {t('historyLockedBody', {
                            defaultValue:
                              'Chat history beyond 90 days is available on the Business plan.',
                          })}
                        </span>
                        <Button
                          type="primary"
                          onClick={() => {
                            setIsHistoryPopoverOpen(false);
                            if (isAppSumoUser) {
                              trackAppSumoEvent(AppSumoUpsellEvents.LOCKED_HISTORY_VIEW_CLICKED, { feature: 'project_updates_history' });
                              trackAppSumoEvent(AppSumoUpsellEvents.UPGRADE_NOW_CLICKED, { feature: 'project_updates_history' });
                            }
                            dispatch(toggleUpgradeModal('project_view_updates'));
                          }}
                        >
                          {t('upgradeNow', { defaultValue: 'Upgrade Now' })}
                        </Button>
                      </Flex>
                    }
                  >
                    <Button size="small">
                      {t('viewFullHistory', { defaultValue: 'View Full History' })}
                    </Button>
                  </Popover>
                </Flex>
              )}
              {visibleUpdates.map((item, index) => {
                const isUserComment = item.user_id === user.id;
                const isGrouped = shouldGroupWithPrevious(index, visibleUpdates);

                const showTimeSeparator =
                  index === 0 ||
                  (index > 0 &&
                    isDifferentDay(
                      item.created_at || '',
                      visibleUpdates[index - 1].created_at || ''
                    ));

                return (
                  <div
                    key={item.id || index}
                    className={`chat-msg-row ${isUserComment ? 'mine' : 'theirs'} ${isGrouped ? 'grouped' : ''}`}
                  >
                    {showTimeSeparator && renderTimeSeparator(item.created_at || '')}

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-end',
                        gap: 8,
                        justifyContent: isUserComment ? 'flex-end' : 'flex-start',
                      }}
                    >
                      {!isUserComment && (
                        <div style={{ width: 28, flexShrink: 0 }}>
                          {!isGrouped && (
                            <SingleAvatar name={item.created_by} avatarUrl={item.avatar_url} size={28} />
                          )}
                        </div>
                      )}

                      <div className="chat-msg-wrapper" style={{ maxWidth: editingCommentId === item.id ? '85%' : '60%', width: editingCommentId === item.id ? '100%' : undefined }}>
                        <div
                          className="chat-msg-toolbar"
                          style={{
                            display:
                              editingCommentId === item.id || item.is_deleted ? 'none' : 'flex',
                          }}
                        >
                          <div className="chat-msg-actions">
                            {REACTIONS.map(emoji => (
                              <button
                                key={emoji}
                                className="quick-emoji"
                                title={emoji}
                                onClick={() => handleReaction(item.id!, emoji)}
                              >
                                {emoji}
                              </button>
                            ))}
                            <div className="hover-divider" />
                            <Tooltip title={t('actions.reply', { defaultValue: 'Reply' })}>
                              <button
                                className="hover-icon-btn"
                                onClick={() => setReplyTo(item)}
                              >
                                <RollbackOutlined style={{ fontSize: 14 }} />
                              </button>
                            </Tooltip>
                            <Tooltip
                              title={t('actions.convertToTask', { defaultValue: 'Convert to task' })}
                            >
                              <button
                                className="hover-icon-btn"
                                onClick={() => handleConvertToTask(item)}
                              >
                                <CheckSquareOutlined style={{ fontSize: 14 }} />
                              </button>
                            </Tooltip>
                            <Tooltip
                              title={
                                item.pinned_at
                                  ? t('actions.unpin', { defaultValue: 'Unpin message' })
                                  : t('actions.pin', { defaultValue: 'Pin message' })
                              }
                            >
                              <button
                                className="hover-icon-btn"
                                onClick={() => handlePinToggle(item)}
                              >
                                {item.pinned_at ? (
                                  <PushpinFilled style={{ fontSize: 13, color: 'var(--wl-primary)' }} />
                                ) : (
                                  <PushpinOutlined style={{ fontSize: 14 }} />
                                )}
                              </button>
                            </Tooltip>
                            {isUserComment && (
                              <>
                                <div className="hover-divider" />
                                <Tooltip title={t('actions.edit', { defaultValue: 'Edit' })}>
                                  <Button
                                    type="text"
                                    size="small"
                                    icon={<EditOutlined />}
                                    className="hover-action-btn"
                                    onClick={() =>
                                      startEdit(item.id!, item.content || '', item.mentions)
                                    }
                                  />
                                </Tooltip>
                                <Popconfirm
                                  title={t('deleteConfirmTitle', { defaultValue: 'Delete this update?' })}
                                  description={t('deleteConfirmContent', {
                                    defaultValue:
                                      'Are you sure you want to delete this update? This action cannot be undone.',
                                  })}
                                  okText={t('yes', { defaultValue: 'Yes' })}
                                  cancelText={t('no', { defaultValue: 'No' })}
                                  onConfirm={() => handleDelete(item.id!)}
                                >
                                  <Tooltip title={t('deleteButton', { defaultValue: 'Delete' })}>
                                    <Button
                                      type="text"
                                      size="small"
                                      danger
                                      icon={<DeleteOutlined />}
                                      className="hover-action-btn"
                                    />
                                  </Tooltip>
                                </Popconfirm>
                              </>
                            )}
                          </div>
                        </div>

                        {!isGrouped && !isUserComment && (
                          <div className="chat-msg-author">{item.created_by}</div>
                        )}

                        {item.is_deleted ? (
                          <div
                            className={`chat-msg-bubble ${isUserComment ? 'mine' : 'theirs'} deleted`}
                          >
                            <span style={{ fontStyle: 'italic', opacity: 0.65 }}>
                              {t('messageDeleted', { defaultValue: 'This message was deleted' })}
                            </span>
                          </div>
                        ) : editingCommentId === item.id ? (
                          <div className="updates-edit-container" style={{ width: '100%', minWidth: 320, margin: '4px 0' }}>
                            <RichCommentEditor
                              value={editContent}
                              controlled
                              onChange={({ html, mentions }: RichCommentChange) => {
                                setEditContent(html);
                                setEditSelectedMembers(
                                  mentions.map(m => ({
                                    id: m.id,
                                    team_member_id: m.id,
                                    name: m.name,
                                    user_id: m.id,
                                  }))
                                );
                              }}
                              onSubmit={() => handleEdit(item.id!, item.content || '')}
                              mentionOptions={mentionMemberOptions}
                              themeMode={themeMode}
                              autoFocus
                              placeholder={t('writeComment', { defaultValue: 'Write a comment...' })}
                              minHeight={80}
                              maxHeight={240}
                              maxLength={5000}
                            />
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                              <Typography.Text
                                type="secondary"
                                style={{ fontSize: 11, marginRight: 'auto' }}
                              >
                                {t('pressCmdEnterToSubmit', {
                                  defaultValue: 'Press Ctrl+Enter (or Cmd+Enter) to submit',
                                })}
                              </Typography.Text>
                              <Button size="small" onClick={() => setEditingCommentId(null)}>
                                {t('cancelButton', { defaultValue: 'Cancel' })}
                              </Button>
                              <Button
                                size="small"
                                type="primary"
                                onClick={() => handleEdit(item.id!, item.content || '')}
                              >
                                {t('actions.save', { defaultValue: 'Save' })}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className={`chat-msg-bubble ${isUserComment ? 'mine' : 'theirs'}`}>
                            {item.pinned_at && (
                              <div className="chat-msg-pin-indicator">
                                <PushpinFilled style={{ fontSize: 11 }} />
                                <span>
                                  {item.pinned_by_name
                                    ? `${t('pinnedBy', { defaultValue: 'Pinned by' })} ${item.pinned_by_name}`
                                    : t('pinned', { defaultValue: 'Pinned' })}
                                </span>
                              </div>
                            )}
                            {item.reply_to && (
                              <div className="chat-msg-reply-quote">
                                <span className="chat-msg-reply-author">
                                  {item.reply_to.is_deleted
                                    ? ''
                                    : item.reply_to.author_name || ''}
                                </span>
                                <span className="chat-msg-reply-snippet">
                                  {item.reply_to.is_deleted ? (
                                    <em>{t('messageDeleted', { defaultValue: 'This message was deleted' })}</em>
                                  ) : (
                                    item.reply_to.content_snippet
                                  )}
                                </span>
                              </div>
                            )}
                            {renderCommentContent(item.content || '', item.mentions)}
                            {item.attachments?.map(attachment => (
                              <a
                                key={attachment.id || attachment.url}
                                href={attachment.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="chat-msg-attachment"
                              >
                                <PaperClipOutlined />
                                <span className="chat-msg-attachment-name">
                                  {attachment.name || t('attachment', { defaultValue: 'Attachment' })}
                                </span>
                              </a>
                            ))}
                            {item.edited && (
                              <Tooltip
                                title={
                                  item.last_edited_at
                                    ? t('editedTooltip', {
                                      defaultValue: 'Edited {{time}} by {{author}}',
                                      time: fromNow(item.last_edited_at, i18n.language),
                                      author:
                                        item.last_edited_by_name ||
                                        t('unknown', { defaultValue: 'Unknown' }),
                                    })
                                    : t('edited', { defaultValue: '(edited)' })
                                }
                              >
                                <span
                                  style={{
                                    fontSize: 11,
                                    marginLeft: 8,
                                    fontStyle: 'italic',
                                    opacity: 0.7,
                                  }}
                                >
                                  {t('edited', { defaultValue: '(edited)' })}
                                </span>
                              </Tooltip>
                            )}
                          </div>
                        )}

                        {item.reactions && item.reactions.length > 0 && (
                          <div style={{ marginTop: 6, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            {item.reactions.map((reaction: any) => {
                              const hasReacted = reaction.users?.some(
                                (u: any) => u.user_id === user.id
                              );
                              return (
                                <Tooltip
                                  key={reaction.emoji}
                                  title={reaction.users?.map((u: any) => u.user_name).join(', ') || ''}
                                >
                                  <span
                                    onClick={() => {
                                      if (hasReacted) {
                                        handleRemoveReaction(item.id!, reaction.emoji);
                                      } else {
                                        handleReaction(item.id!, reaction.emoji);
                                      }
                                    }}
                                    className={`reaction ${hasReacted ? 'reacted' : ''}`}
                                  >
                                    {reaction.emoji} {reaction.count}
                                  </span>
                                </Tooltip>
                              );
                            })}
                          </div>
                        )}

                        <div className="chat-msg-time">{dayjs(item.created_at).format('HH:mm')}</div>
                      </div>

                      {isUserComment && (
                        <div style={{ width: 28, flexShrink: 0 }}>
                          {!isGrouped && (
                            <SingleAvatar name={item.created_by} avatarUrl={item.avatar_url} size={28} />
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div
        className="updates-input-container"
        style={{
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          backgroundColor: token.colorBgContainer,
          position: 'relative',
          zIndex: 10,
          overflow: 'visible',
        }}
      >
        {replyTo && (
          <div
            className="chat-reply-bar"
            style={{
              maxWidth: '900px',
              margin: '0 auto 6px',
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 10px',
              borderRadius: 8,
              background: token.colorFillTertiary,
              borderLeft: `3px solid ${token.colorPrimary}`,
            }}
          >
            <RollbackOutlined style={{ fontSize: 13, color: token.colorTextSecondary }} />
            <div style={{ flex: 1, minWidth: 0, fontSize: 12 }}>
              <div style={{ fontWeight: 600 }}>
                {t('replyingTo', { defaultValue: 'Replying to' })} {replyTo.created_by}
              </div>
              <div
                style={{
                  color: token.colorTextSecondary,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {toPlainText(replyTo).slice(0, 150)}
              </div>
            </div>
            <button
              onClick={() => setReplyTo(null)}
              style={{
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                color: token.colorTextSecondary,
                flexShrink: 0,
              }}
            >
              <CloseOutlined style={{ fontSize: 12 }} />
            </button>
          </div>
        )}

        <Flex
          align={commentValue.trim() ? 'flex-end' : 'center'}
          gap={10}
          style={{
            maxWidth: '900px',
            margin: '0 auto',
            width: '100%',
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <RichCommentEditor
              placeholder={t('inputPlaceholder', { defaultValue: 'Write an update...' })}
              mentionOptions={mentionMemberOptions}
              value={commentValue}
              controlled
              onChange={({ html, mentions }) => {
                setCommentValue(html);
                setSelectedMembers(
                  mentions.map(m => {
                    const pm = projectMembers.find(member => member.user_id === m.id);
                    return {
                      id: m.id,
                      team_member_id: pm?.id || m.id,
                      name: m.name,
                      user_id: m.id,
                    };
                  })
                );
              }}
              onSubmit={onFinish}
              themeMode={themeMode}
              minHeight={55}
              maxHeight={160}
            />
          </div>

          <Button
            type="primary"
            onClick={onFinish}
            loading={submitting}
            disabled={submitting || !commentValue.trim()}
            className="send-button"
            style={{
              height: 32,
              flexShrink: 0,
              fontWeight: 500,
            }}
          >
            {t('addButton', { defaultValue: 'Send' })}
          </Button>
        </Flex>
      </div>
    </Card >
  );
};

export default ProjectViewUpdates;
