import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Flex,
  Row,
  Tag,
  Typography,
  AuditOutlined,
  CheckOutlined,
  FileTextOutlined,
  FlagOutlined,
  CheckSquareOutlined,
  LockOutlined,
  theme,
} from '@/shared/antd-imports';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useMessage } from '@/hooks/useMessage';
import {
  useDecideApprovalMutation,
  useGetApprovalQuery,
  useGetThreadsQuery,
  usePostCommentMutation,
} from '@/store/api-v2';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useClientAccess } from '@/hooks/useClientAccess';
import { useFileAccess } from '@/hooks/useFileActions';
import { useFormatters } from '@/hooks/useFormatters';
import { useResponsive } from '@/hooks/useResponsive';
import {
  CommentComposer,
  DetailModal,
  MessageList,
  QueryState,
  RichTextField,
  RichTextView,
  StatusTag,
  errorCode,
  errorMessage,
  isRichTextEmpty,
  richTextToPlain,
  useRoleLabel,
} from '@/components/v2';
import type { ClientApprovalDetailV2 } from '@/types/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { clearApprovalDraft, readApprovalDraft, saveApprovalDraft } from '@/utils/approvalDraft';
import { signalStepUpRequired } from '@/utils/stepUp';

const NUDGE_CONFIRM_DELAY_MS = 600;

const findScrollParent = (element: HTMLElement): HTMLElement | null => {
  let parent = element.parentElement;
  while (parent) {
    const { overflowY } = window.getComputedStyle(parent);
    if ((overflowY === 'auto' || overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
};

const LINK_ICONS = {
  file: <FileTextOutlined />,
  milestone: <FlagOutlined />,
  task: <CheckSquareOutlined />,
  freeform: <AuditOutlined />,
} as const;

/** One approval in a dialog over the list: what is being approved, the decision card, history and a discussion (spec #2522). */
export const ApprovalDetail: React.FC<{ id: string | undefined; onClose: () => void }> = ({ id, onClose }) => {
  const { t } = useTranslation();
  const query = useGetApprovalQuery(id ?? '', { skip: !id });
  // Which approval a late answer may still keep or clear a comment for. The dialog keeps its content while it
  // fades out, so the content itself cannot tell that it was closed.
  const openId = useRef<string | undefined>(undefined);
  useEffect(() => {
    openId.current = id;
    return () => {
      openId.current = undefined;
    };
  }, [id]);

  return (
    <DetailModal open={Boolean(id)} onClose={onClose} title={t('approvals.title', { defaultValue: 'Approvals' })}>
      <QueryState
        {...query}
        refetch={query.refetch}
        onBack={onClose}
        backLabel={t('approvals.backToApprovals', { defaultValue: 'Back to approvals' })}
      >
        {query.data && <ApprovalBody approval={query.data} openId={openId} />}
      </QueryState>
    </DetailModal>
  );
};

const ApprovalBody: React.FC<{
  approval: ClientApprovalDetailV2;
  openId: React.RefObject<string | undefined>;
}> = ({ approval, openId }) => {
  const { t } = useTranslation();
  const message = useMessage();
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const { can, me, authMethod, sections } = useClientAccess();
  const { openFile } = useFileAccess();
  const { isMobile } = useResponsive();
  const roleLabelOf = useRoleLabel();
  const { date, dateTime } = useFormatters();
  const [decide] = useDecideApprovalMutation();
  const [postComment] = usePostCommentMutation();
  const { data: threads } = useGetThreadsQuery({ projectId: approval.project_id });

  const userId = useAppSelector(state => state.auth.user?.id) ?? '';
  const [comment, setComment] = useState('');
  // "Request changes" without a comment asks once before it records an empty one.
  const [nudge, setNudge] = useState(false);
  const [nudgeLocked, setNudgeLocked] = useState(false);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const nudgeOpenedAtRef = useRef(0);
  const decisionFieldRef = useRef<HTMLDivElement>(null);
  const stickyFooterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inFlight.current = false;
    nudgeOpenedAtRef.current = 0;
    setComment(readApprovalDraft({ userId, approvalId: approval.id, revision: approval.revision }));
    setNudge(false);
    setNudgeLocked(false);
    setPending(false);
  }, [approval.id, approval.revision, userId]);

  useEffect(() => {
    if (!nudgeLocked) return undefined;
    const timer = window.setTimeout(() => setNudgeLocked(false), NUDGE_CONFIRM_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [nudgeLocked]);

  const focusCommentEditor = () => {
    const textbox = decisionFieldRef.current?.querySelector<HTMLElement>('[role="textbox"], textarea');
    textbox?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!nudge || !isMobile) return undefined;
    const container = decisionFieldRef.current;
    if (!container) return undefined;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = prefersReducedMotion ? 'auto' : 'smooth';

    const frameId = window.requestAnimationFrame(() => {
      const footerHeight = stickyFooterRef.current?.getBoundingClientRect().height ?? 0;
      const scrollParent = findScrollParent(container);
      if (scrollParent) {
        const parentRect = scrollParent.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        const footerTop = stickyFooterRef.current?.getBoundingClientRect().top ?? parentRect.bottom;
        const visibleTop = parentRect.top + 12;
        const visibleBottom = Math.min(parentRect.bottom, footerTop) - 12;

        if (containerRect.top < visibleTop) {
          scrollParent.scrollBy?.({ top: containerRect.top - visibleTop, behavior });
        } else if (containerRect.bottom > visibleBottom) {
          const delta = Math.min(containerRect.bottom - visibleBottom, Math.max(0, containerRect.top - visibleTop));
          if (delta > 0) scrollParent.scrollBy?.({ top: delta, behavior });
        }
      } else {
        container.style.scrollMarginBottom = `${footerHeight + 16}px`;
        container.scrollIntoView?.({ behavior, block: 'nearest' });
      }

      focusCommentEditor();
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [nudge, isMobile]);

  const link = approval.linked_item;
  const awaiting = approval.status === 'awaiting';
  // Asked before the comment is written: signing in again would lose it.
  const needsEmailCode = approval.can_decide && approval.requires_email_code && authMethod === 'link';
  const fileMoved =
    link.type === 'file' && link.available && link.file_version !== null && link.current_file_version != null && link.current_file_version > link.file_version;
  const thread = threads?.find(x => x.context.type === 'approval' && x.context.ref_id === approval.id);
  const history = [...approval.history].sort((a, b) => b.at.localeCompare(a.at));

  const activateNudge = () => {
    if (isMobile) {
      nudgeOpenedAtRef.current = Date.now();
      setNudgeLocked(true);
      focusCommentEditor();
    }
    setNudge(true);
  };

  const submit = async (outcome: 'approved' | 'changes_requested') => {
    // One decision per request: guard against a double click before the server answers.
    if (inFlight.current || !awaiting || !approval.can_decide) return;
    if (outcome === 'changes_requested' && isRichTextEmpty(comment)) {
      if (!nudge) {
        activateNudge();
        return;
      }
      if (isMobile && Date.now() - nudgeOpenedAtRef.current < NUDGE_CONFIRM_DELAY_MS) {
        return;
      }
    }
    inFlight.current = true;
    setPending(true);
    try {
      const result = await decide({
        id: approval.id,
        outcome,
        comment: isRichTextEmpty(comment) ? '' : comment,
        confirmEmpty: outcome === 'changes_requested' && isRichTextEmpty(comment),
      }).unwrap();
      if (openId.current === approval.id) clearApprovalDraft();
      if (!result.recorded) {
        void message.info(t('approvals.alreadyRecorded', { defaultValue: 'A decision was already recorded for this approval.' }));
      } else if (outcome === 'approved') {
        void message.success(
          t('approvals.approvedToast', {
            item: link.file_version ? `${decodeHtmlEntities(link.name)} v${link.file_version}` : decodeHtmlEntities(link.name),
            defaultValue: 'Approved. Your team is notified and {{item}} is recorded as approved.',
          })
        );
      } else {
        void message.success(t('approvals.changesToast', { defaultValue: 'Changes requested. Your team is notified and will send a new revision.' }));
      }
    } catch (error) {
      inFlight.current = false;
      if (errorCode(error) === 'COMMENT_REQUIRED') activateNudge();
      else if (errorCode(error) === 'STEP_UP_REQUIRED') {
        // Staff turned the code on after this page loaded. The dialog is already open: keep what was written.
        if (userId && openId.current === approval.id && !isRichTextEmpty(comment)) {
          saveApprovalDraft({ userId, approvalId: approval.id, revision: approval.revision, comment });
        }
      } else void message.error(errorMessage(error) ?? t('approvals.decideFailed', { defaultValue: 'We could not record your decision. Please try again.' }));
    } finally {
      setPending(false);
    }
  };

  const sendComment = async (text: string) => {
    try {
      await postComment({ project_id: approval.project_id, context: { type: 'approval', ref_id: approval.id }, text }).unwrap();
      void message.success(t('discussions.posted', { defaultValue: 'Comment posted. Your team is notified.' }));
    } catch (error) {
      void message.error(errorMessage(error) ?? t('discussions.postFailed', { defaultValue: 'We could not post your comment. Please try again.' }));
      throw error;
    }
  };

  const openLinked = () => {
    if (!link.id) return;
    if (link.type === 'file') {
      // Without the Files tab the file they were sent still opens, on its own.
      if (sections.files) navigate(`/projects/${approval.project_id}/files?file=${link.id}`);
      else void openFile({ id: link.id, name: link.name }, 'preview', link.file_version ?? undefined);
    }
    if (link.type === 'milestone') navigate(`/projects/${approval.project_id}/milestones?ms=${link.id}`);
    if (link.type === 'task') navigate(`/projects/${approval.project_id}/tasks?task=${link.id}`);
  };

  const canOpenLinked = link.type === 'milestone' ? sections.progress : link.type === 'task' ? sections.tasks : true;

  const roleLabel = roleLabelOf(me?.role);

  const approveButtonStyle: React.CSSProperties | undefined = isMobile
    ? { flex: '1 1 130px', minHeight: 44, height: 'auto', whiteSpace: 'normal', maxWidth: '100%', paddingBlock: 8 }
    : undefined;
  const changesButtonStyle: React.CSSProperties | undefined = isMobile
    ? {
        flex: nudge ? '1 1 100%' : '1 1 160px',
        // antd animates every property. The bar must reach its new height at once: the hint is scrolled above it.
        transitionProperty: 'color, background-color, border-color',
        minHeight: 44,
        height: 'auto',
        whiteSpace: 'normal',
        maxWidth: '100%',
        paddingBlock: 8,
      }
    : undefined;
  const decisionButtons = (
    <Flex gap={10} wrap={isMobile ? 'wrap' : undefined}>
      <Button
        type="primary"
        icon={<CheckOutlined />}
        disabled={pending}
        onClick={() => void submit('approved')}
        style={approveButtonStyle}
      >
        {t('approvals.approve', { defaultValue: 'Approve' })}
      </Button>
      <Button
        disabled={pending || (isMobile && nudge && nudgeLocked)}
        onClick={() => void submit('changes_requested')}
        style={changesButtonStyle}
      >
        {nudge
          ? t('approvals.changesNoComment', { defaultValue: 'Request changes without a comment' })
          : t('approvals.requestChanges', { defaultValue: 'Request changes' })}
      </Button>
    </Flex>
  );

  return (
    <div>
      <Flex justify="space-between" align="flex-start" gap={12} wrap="wrap" style={{ marginBottom: 14 }}>
        <div style={{ minWidth: 0 }}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {decodeHtmlEntities(approval.title)}
          </Typography.Title>
          <Typography.Text type="secondary">
            {approval.ref_no} · {decodeHtmlEntities(approval.project_name)} · {t('approvals.revision', { count: approval.revision, defaultValue: 'Revision {{count}}' })}
          </Typography.Text>
        </div>
        <StatusTag kind="approval" status={approval.status} />
      </Flex>

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={16}>
          <Card title={t('approvals.whatYouApprove', { defaultValue: 'What you are approving' })} style={{ marginBottom: 16 }}>
            <Flex
              justify="space-between"
              align="center"
              gap={10}
              style={{ padding: '10px 12px', border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG }}
            >
              <Flex gap={10} align="center">
                <span aria-hidden style={{ fontSize: 18 }}>{LINK_ICONS[link.type]}</span>
                <div>
                  <Typography.Text strong style={{ display: 'block' }}>{decodeHtmlEntities(link.name)}</Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                    {link.type === 'file'
                      ? t('approvals.versionN', { version: link.file_version, defaultValue: 'Version {{version}}' })
                      : link.type === 'task'
                        ? t('approvals.linkType.task', { defaultValue: 'Task' })
                        : link.type === 'freeform'
                          ? t('approvals.linkType.freeform', { defaultValue: 'Details from your team' })
                          : t('approvals.linkType.milestone', { defaultValue: 'Milestone' })}
                  </Typography.Text>
                </div>
              </Flex>
              {link.type !== 'freeform' &&
                (link.available ? canOpenLinked && (
                  <Button size="small" onClick={openLinked}>
                    {link.type === 'file'
                      ? t('approvals.openFile', { defaultValue: 'Open file' })
                      : link.type === 'task'
                        ? t('approvals.openTask', { defaultValue: 'Open task' })
                        : t('approvals.openMilestone', { defaultValue: 'Open milestone' })}
                  </Button>
                ) : (
                  <Tag icon={<LockOutlined />}>{t('approvals.noLongerShared', { defaultValue: 'No longer shared' })}</Tag>
                ))}
            </Flex>

            {link.type === 'freeform' && (
              <div style={{ marginTop: 10 }}>
                {link.description ? (
                  <div style={{ lineHeight: 1.6 }}>
                    <RichTextView value={link.description} />
                  </div>
                ) : (
                  <Typography.Text type="secondary">
                    {t('approvals.noDescription', { defaultValue: 'Your team did not add a description. See the instructions below.' })}
                  </Typography.Text>
                )}
                {approval.earlier_revisions.length > 0 && (
                  <div style={{ marginTop: 10, paddingTop: 8, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
                    <Typography.Text type="secondary" strong style={{ fontSize: token.fontSizeSM }}>
                      {t('approvals.earlierRevisions', { defaultValue: 'EARLIER REVISIONS' })}
                    </Typography.Text>
                    {approval.earlier_revisions.map(item => (
                      <div key={item.revision} style={{ fontSize: token.fontSizeSM, marginTop: 4 }}>
                        <b>{t('approvals.revision', { count: item.revision, defaultValue: 'Revision {{count}}' })}:</b>{' '}
                        {richTextToPlain(item.description) || t('approvals.noDescriptionShort', { defaultValue: 'No description.' })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {fileMoved && (
              <Alert
                type="info"
                showIcon
                style={{ marginTop: 10 }}
                message={t('approvals.fileMoved', {
                  approved: link.file_version,
                  current: link.current_file_version,
                  defaultValue: 'This approval covers v{{approved}}. The file is now v{{current}}, so your decision applies to the earlier version.',
                })}
              />
            )}

            <Typography.Text type="secondary" strong style={{ display: 'block', margin: '16px 0 6px', fontSize: token.fontSizeSM }}>
              {t('approvals.instructions', { defaultValue: 'INSTRUCTIONS' })}
            </Typography.Text>
            <div style={{ lineHeight: 1.6 }}>
              {approval.instructions ? (
                <RichTextView value={approval.instructions} />
              ) : (
                <Typography.Text>{t('approvals.noInstructions', { defaultValue: 'No instructions were added.' })}</Typography.Text>
              )}
            </div>
            <Flex gap={18} wrap="wrap" style={{ marginTop: 14 }}>
              {approval.requested_by && (
                <Typography.Text type="secondary">{t('approvals.requestedBy', { name: approval.requested_by, defaultValue: 'Requested by {{name}}' })}</Typography.Text>
              )}
              {approval.approver_name && (
                <Typography.Text type="secondary">{t('approvals.approver', { name: approval.approver_name, defaultValue: 'Approver: {{name}}' })}</Typography.Text>
              )}
              {approval.due_date && (
                <Typography.Text type="secondary">{t('approvals.dueOn', { date: date(approval.due_date), defaultValue: 'Due {{date}}' })}</Typography.Text>
              )}
            </Flex>
          </Card>

          {approval.decision && (
            <Card
              title={t('approvals.decisionCard', { defaultValue: 'Decision' })}
              style={{ marginBottom: 16, borderColor: approval.decision.outcome === 'approved' ? token.colorSuccessBorder : token.colorErrorBorder }}
            >
              <Typography.Text strong>
                {approval.decision.outcome === 'approved'
                  ? t('approvals.approvedBy', { name: approval.decision.decided_by, defaultValue: 'Approved by {{name}}' })
                  : t('approvals.changesBy', { name: approval.decision.decided_by, defaultValue: 'Changes requested by {{name}}' })}
              </Typography.Text>
              <Typography.Text type="secondary"> · {dateTime(approval.decision.decided_at)}</Typography.Text>
              {approval.decision.comment && (
                <div style={{ marginTop: 6 }}>
                  <RichTextView value={approval.decision.comment} />
                </div>
              )}
              <Typography.Text type="secondary" style={{ display: 'block', fontSize: token.fontSizeSM, marginTop: 8 }}>
                {t('approvals.decisionFinal', { defaultValue: 'A decision is final. Changing it needs a new revision from your team.' })}
              </Typography.Text>
            </Card>
          )}

          {awaiting && (
            <Card title={t('approvals.yourDecision', { defaultValue: 'Your decision' })} style={{ marginBottom: 16 }}>
              {needsEmailCode ? (
                <>
                  <Alert
                    type="info"
                    showIcon
                    icon={<LockOutlined />}
                    style={{ marginBottom: 12 }}
                    message={t('approvals.emailCodeRequired', {
                      defaultValue: 'Your team asks for an email code before this can be decided, because you signed in from a shared link.',
                    })}
                  />
                  <Button type="primary" onClick={signalStepUpRequired} style={isMobile ? { minHeight: 44 } : undefined}>
                    {t('approvals.continueWithCode', { defaultValue: 'Continue with an email code' })}
                  </Button>
                </>
              ) : approval.can_decide ? (
                <>
                  <div ref={decisionFieldRef}>
                    <RichTextField
                      value={comment}
                      maxLength={2000}
                      minHeight={72}
                      ariaLabel={t('approvals.commentLabel', { defaultValue: 'Decision comment' })}
                      placeholder={t('approvals.commentPlaceholder', { defaultValue: 'Add a comment (optional, but helpful if you request changes)' })}
                      onChange={value => {
                        setComment(value);
                        clearApprovalDraft();
                        nudgeOpenedAtRef.current = 0;
                        setNudge(false);
                        setNudgeLocked(false);
                      }}
                    />
                    {nudge && (
                      <Alert
                        type="warning"
                        showIcon
                        style={{ marginTop: 10 }}
                        message={t('approvals.nudge', {
                          defaultValue:
                            'Tell your team what to change. A comment is optional, but it saves a round of questions. Add one, or choose “Request changes without a comment”.',
                        })}
                      />
                    )}
                  </div>
                  {!isMobile && <div style={{ marginTop: 12 }}>{decisionButtons}</div>}
                </>
              ) : (
                <>
                  <Alert
                    type="info"
                    showIcon
                    icon={<LockOutlined />}
                    style={{ marginBottom: 12 }}
                    message={
                      !can.approve
                        ? t('approvals.cannotRole', {
                            role: roleLabel,
                            defaultValue: 'As a {{role}} you can view this approval but not decide it.',
                          })
                        : t('approvals.cannotNotApprover', {
                            name: approval.approver_name ?? '',
                            defaultValue: 'Only {{name}} was asked to decide this approval. You can follow along here.',
                          })
                    }
                  />
                  <Flex gap={10}>
                    <Button type="primary" disabled>
                      {t('approvals.approve', { defaultValue: 'Approve' })}
                    </Button>
                    <Button disabled>{t('approvals.requestChanges', { defaultValue: 'Request changes' })}</Button>
                  </Flex>
                </>
              )}
            </Card>
          )}

          <Card title={t('approvals.discussion', { defaultValue: 'Discussion about this approval' })}>
            <MessageList
              messages={thread?.messages ?? []}
              emptyText={t('approvals.noComments', { defaultValue: 'No comments yet. Ask your team a question here before you decide.' })}
            />
            <CommentComposer
              canComment={can.comment}
              placeholder={t('approvals.commentOn', { defaultValue: 'Comment on this approval…' })}
              lockedText={t('locked.comment', { defaultValue: "Client Viewers can't comment." })}
              onSend={sendComment}
            />
          </Card>
        </Col>

        <Col xs={24} lg={8}>
          <Card title={t('approvals.history', { defaultValue: 'History' })}>
            {history.map((entry, index) => (
              <div key={`${entry.at}-${index}`} style={{ padding: '8px 0', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
                <div style={{ fontSize: token.fontSizeSM }}>
                  <b>{entry.actor}</b> {entry.text}
                </div>
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                  {dateTime(entry.at)}
                </Typography.Text>
              </div>
            ))}
            {history.length === 0 && (
              <Typography.Text type="secondary">{t('approvals.noHistory', { defaultValue: 'No history yet.' })}</Typography.Text>
            )}
          </Card>
        </Col>
      </Row>

      {/* Last in the scrolling dialog, so on a phone it stays in reach from the first line to the last. */}
      {isMobile && awaiting && approval.can_decide && !needsEmailCode && (
        <div
          ref={stickyFooterRef}
          style={{
            position: 'sticky',
            bottom: 0,
            zIndex: 20,
            marginTop: 12,
            padding: '12px 0 calc(4px + env(safe-area-inset-bottom, 0px))',
            background: token.colorBgElevated,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {decisionButtons}
        </div>
      )}
    </div>
  );
};
