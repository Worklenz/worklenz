import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AuditOutlined, CheckCircleOutlined, FileDoneOutlined, FlagOutlined, MessageOutlined, RightOutlined, SwapOutlined } from '@ant-design/icons';
import { ArcElement, BarElement, CategoryScale, Chart as ChartJS, Legend, LinearScale, Tooltip as ChartTooltip } from 'chart.js';
import { Bar, Doughnut } from 'react-chartjs-2';
import { Button, Card, Empty, Flex, Progress, Tag, Typography, theme } from '@/shared/antd-imports';
import {
  ClientProjectStatusTag,
  MilestoneStatusTag,
  ApprovalStatusTag,
  formatPortalDate,
  formatPortalDateTime,
} from '@/components/client-portal/v2';
import type {
  ClientApprovalView,
  ClientChangeRequestView,
  ClientDashboardView,
  ClientProjectView,
  ClientThreadView,
  DashboardLayoutView,
  DashboardWidgetInstance,
  DashboardWidgetType,
  ProjectSections,
} from '@/types/client-portal/v2';
import { ActionRow, DueTag, PageHeader, PreviewListCard, StatTile, useContainerWidth } from './PreviewShared';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { formatMoneyTotals } from '../invoices/invoices-list-helpers';

ChartJS.register(ArcElement, BarElement, CategoryScale, LinearScale, ChartTooltip, Legend);

const GRID_COLS = 12;
const ROW_HEIGHT = 40;
const GRID_GAP = 16;
/** Below this width the real portal stacks the widgets instead of using the grid. */
const STACK_BELOW_WIDTH = 760;

const DEFAULT_CARD_FIELDS = ['status', 'progress', 'phase', 'nextMilestone', 'expectedCompletion'];

/** The widgets and card fields of a section the client may not get. */
const PROGRESS_WIDGETS: readonly DashboardWidgetType[] = ['tile-upcoming-milestones', 'upcoming-milestones', 'chart-project-progress'];
const PROGRESS_CARD_FIELDS = ['progress', 'phase', 'nextMilestone'];

const ALL_SECTIONS: ProjectSections = { progress: true, tasks: true, files: true };

const CARD_FILL: CSSProperties = { height: '100%', display: 'flex', flexDirection: 'column' };
const CARD_BODY_SCROLL = { body: { flex: 1, minHeight: 0, overflow: 'auto' } } as const;

const defaultLayout = (hasUnpaid: boolean, showsProgress: boolean): DashboardWidgetInstance[] => {
  const tiles: DashboardWidgetType[] = ['tile-active-projects', 'tile-pending-actions'];
  if (showsProgress) tiles.push('tile-upcoming-milestones');
  if (hasUnpaid) tiles.push('tile-unpaid');
  const tileWidth = GRID_COLS / tiles.length;
  const widgets: DashboardWidgetInstance[] = [
    ...tiles.map((type, index) => ({ type, x: index * tileWidth, y: 0, w: tileWidth, h: 3, hidden: false })),
    { type: 'needs-action', x: 0, y: 3, w: showsProgress ? 6 : GRID_COLS, h: 9, hidden: false },
    { type: 'upcoming-milestones', x: 6, y: 3, w: 6, h: 9, hidden: false },
    {
      type: 'projects',
      x: 0,
      y: 12,
      w: 12,
      h: 11,
      hidden: false,
      settings: { projectIds: 'all', cardFields: DEFAULT_CARD_FIELDS, view: 'cards' },
    },
    { type: 'recent-activity', x: 0, y: 23, w: 12, h: 8, hidden: false },
  ];
  const charts: DashboardWidgetType[] = ['chart-projects-by-status', 'chart-project-progress', 'chart-open-items'];
  charts.forEach((type, index) => widgets.push({ type, x: index * 4, y: 31, w: 4, h: 8, hidden: true }));
  return widgets;
};

interface DashboardViewProps {
  dashboard: ClientDashboardView;
  /** The parts of a project the client gets. */
  sections?: ProjectSections;
  layout: DashboardLayoutView | null;
  approvals?: ClientApprovalView[];
  changeRequests?: ClientChangeRequestView[];
  threads?: ClientThreadView[];
  canApprove: boolean;
  seesBilling?: boolean;
  firstName: string;
  organizationName?: string;
  portalTitle?: string;
  isPhone?: boolean;
  onOpenProject?: (projectId: string) => void;
  onPreviewAction?: () => void;
}

/** The home page: Needs your decision block plus the user's own widget arrangement, rendered read-only. */
export const PreviewDashboard = ({
  dashboard,
  sections = ALL_SECTIONS,
  layout,
  approvals = [],
  changeRequests = [],
  threads = [],
  canApprove,
  seesBilling = false,
  firstName,
  organizationName,
  portalTitle,
  isPhone = false,
  onOpenProject,
  onPreviewAction,
}: DashboardViewProps) => {
  const { t } = useTranslation('client-portal-v2-preview');
  const { ref, width } = useContainerWidth<HTMLDivElement>();

  const hasUnpaid = seesBilling && dashboard.unpaid_by_currency !== undefined;
  const widgets = (layout?.widgets ?? defaultLayout(hasUnpaid, sections.progress))
    .filter(widget => sections.progress || !PROGRESS_WIDGETS.includes(widget.type))
    .filter(widget => widget.type !== 'tile-unpaid' || hasUnpaid)
    .filter(widget => !widget.hidden);
  const isStacked = width > 0 && width < STACK_BELOW_WIDTH;
  const ordered = [...widgets].sort((a, b) => a.y - b.y || a.x - b.x);
  const awaitingApprovals = approvals.filter(item => item.status === 'awaiting');
  const approvalCanDecide = new Map(approvals.map(item => [item.id, canApprove && item.can_decide]));
  const decisionItems = buildPreviewDecisionItems({
    dashboard,
    approvals,
    changeRequests,
    threads,
    canApprove,
    invoicesVisible: hasUnpaid,
    generalConversationLabel: t('discussions.generalConversation', {
      defaultValue: 'General conversation',
    }),
  });

  if (isPhone) {
    return (
      <div ref={ref} data-testid="preview-dashboard-phone">
        <PageHeader
          title={
            firstName
              ? t('dashboard.hiGreeting', { name: firstName, defaultValue: 'Hi {{name}}' })
              : t('nav.dashboard', { defaultValue: 'Home' })
          }
        />
        <NeedsYourDecisionBlock
          items={decisionItems}
          canApprove={canApprove}
          onPreviewAction={onPreviewAction}
        />
        <MobileProjectsSection projects={dashboard.projects} onOpenProject={onOpenProject} />
      </div>
    );
  }

  const body = (widget: DashboardWidgetInstance) => (
    <WidgetBody
      sections={sections}
      widget={widget}
      dashboard={dashboard}
      canApprove={canApprove}
      approvalCanDecide={approvalCanDecide}
    />
  );

  const subtitle =
    organizationName && portalTitle
      ? t('dashboard.greetingMeta', {
          org: organizationName,
          workspace: portalTitle,
          count: awaitingApprovals.length,
          defaultValue: '{{org}} with {{workspace}} · {{count}} awaiting decision.',
        })
      : t('dashboard.welcomeBack', {
          name: firstName,
          defaultValue: 'Welcome back, {{name}}. Here is where your projects stand.',
        });

  return (
    <div ref={ref}>
      <PageHeader
        title={t('dashboard.hello', { name: firstName, defaultValue: 'Hello {{name}}' })}
        subtitle={subtitle}
      />
      <NeedsYourDecisionBlock
        items={decisionItems}
        canApprove={canApprove}
        onPreviewAction={onPreviewAction}
      />
      {ordered.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('dashboard.noWidgets', { defaultValue: 'This user’s home page has no widgets.' })}
        />
      ) : isStacked ? (
        <Flex vertical gap={GRID_GAP}>
          {ordered.map(widget => (
            <div key={widget.type} style={{ height: widget.h * ROW_HEIGHT + (widget.h - 1) * GRID_GAP }}>
              {body(widget)}
            </div>
          ))}
        </Flex>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${GRID_COLS}, minmax(0, 1fr))`,
            gridAutoRows: ROW_HEIGHT,
            gap: GRID_GAP,
          }}
        >
          {ordered.map(widget => (
            <div
              key={widget.type}
              style={{ gridColumn: `${widget.x + 1} / span ${widget.w}`, gridRow: `${widget.y + 1} / span ${widget.h}`, minWidth: 0 }}
            >
              {body(widget)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

type PreviewDecisionItemKind = 'approval' | 'change_request' | 'message' | 'invoice';

interface PreviewDecisionItem {
  key: string;
  kind: PreviewDecisionItemKind;
  title: string;
  subtitle: string;
  projectName: string;
  dueDate: string | null;
  sortTimestamp: number | null;
  isTheirDecision: boolean;
  approverName?: string;
  requestedBy?: string;
  requestedAt?: string;
}

const DECISION_KIND_PRIORITY: Record<PreviewDecisionItemKind, number> = {
  approval: 0,
  change_request: 1,
  message: 2,
  invoice: 3,
};

const toTimestamp = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
};

/** Mirrors worklenz-client-portal/src/features/home/decisionItems.ts using PreviewResponse data. */
const buildPreviewDecisionItems = ({
  dashboard,
  approvals,
  changeRequests,
  threads,
  canApprove,
  invoicesVisible,
  generalConversationLabel,
}: {
  dashboard: ClientDashboardView;
  approvals: ClientApprovalView[];
  changeRequests: ClientChangeRequestView[];
  threads: ClientThreadView[];
  canApprove: boolean;
  invoicesVisible: boolean;
  generalConversationLabel: string;
}): PreviewDecisionItem[] => {
  const items: PreviewDecisionItem[] = [];

  for (const approval of approvals) {
    if (approval.status !== 'awaiting') continue;
    const projectName = decodeHtmlEntities(approval.project_name);
    items.push({
      key: `approval-${approval.id}`,
      kind: 'approval',
      title: decodeHtmlEntities(approval.title),
      subtitle: `${approval.ref_no} · ${projectName}`,
      projectName,
      dueDate: approval.due_date,
      sortTimestamp: toTimestamp(approval.requested_at ?? approval.updated_at),
      isTheirDecision: canApprove && approval.can_decide,
      approverName: approval.approver_name,
      requestedBy: approval.requested_by,
      requestedAt: approval.requested_at,
    });
  }

  for (const request of changeRequests) {
    if (!request.needs_your_reply) continue;
    const projectName = decodeHtmlEntities(request.project_name);
    items.push({
      key: `cr-${request.id}`,
      kind: 'change_request',
      title: decodeHtmlEntities(request.title),
      subtitle: `${request.cr_no} · ${projectName}`,
      projectName,
      dueDate: null,
      sortTimestamp: toTimestamp(request.updated_at ?? request.submitted_at),
      isTheirDecision: true,
    });
  }

  for (const thread of threads) {
    if (!thread.unread) continue;
    const lastMessage = thread.messages[thread.messages.length - 1];
    const isGeneral = thread.context.type === 'client' || !thread.project_name;
    const projectName = thread.project_name ? decodeHtmlEntities(thread.project_name) : '';
    items.push({
      key: `thread-${thread.id}`,
      kind: 'message',
      title: isGeneral
        ? generalConversationLabel
        : decodeHtmlEntities(thread.context.label),
      subtitle: projectName,
      projectName,
      dueDate: null,
      sortTimestamp: toTimestamp(lastMessage?.at),
      isTheirDecision: true,
    });
  }

  const unpaid = dashboard.unpaid_by_currency ?? [];
  const positiveUnpaid = unpaid.filter(entry => entry.amount > 0);
  if (invoicesVisible && positiveUnpaid.length > 0) {
    items.push({
      key: 'invoices-unpaid',
      kind: 'invoice',
      title: formatMoneyTotals(positiveUnpaid).join(' · '),
      subtitle: '',
      projectName: '',
      dueDate: null,
      sortTimestamp: null,
      isTheirDecision: true,
    });
  }

  return items.sort((a, b) => {
    const aDue = toTimestamp(a.dueDate);
    const bDue = toTimestamp(b.dueDate);
    if (aDue !== null && bDue !== null) {
      if (aDue !== bDue) return aDue - bDue;
      return DECISION_KIND_PRIORITY[a.kind] - DECISION_KIND_PRIORITY[b.kind];
    }
    if (aDue !== null) return -1;
    if (bDue !== null) return 1;

    if (a.isTheirDecision !== b.isTheirDecision) return a.isTheirDecision ? -1 : 1;
    if (a.kind !== b.kind) return DECISION_KIND_PRIORITY[a.kind] - DECISION_KIND_PRIORITY[b.kind];

    if (a.sortTimestamp !== null && b.sortTimestamp !== null && a.sortTimestamp !== b.sortTimestamp) {
      return a.sortTimestamp - b.sortTimestamp;
    }
    return a.title.localeCompare(b.title);
  });
};

const DECISION_KIND_ICONS: Record<PreviewDecisionItemKind, ReactNode> = {
  approval: <AuditOutlined />,
  change_request: <SwapOutlined />,
  message: <MessageOutlined />,
  invoice: <FileDoneOutlined />,
};

interface NeedsYourDecisionBlockProps {
  items: PreviewDecisionItem[];
  canApprove: boolean;
  onPreviewAction?: () => void;
}

const NeedsYourDecisionBlock = ({
  items,
  canApprove,
  onPreviewAction,
}: NeedsYourDecisionBlockProps) => {
  const { t, i18n } = useTranslation('client-portal-v2-preview');
  const { token } = theme.useToken();

  const hasActionable = items.some(item => item.isTheirDecision);
  const heading =
    items.length > 0 && !hasActionable
      ? t('dashboard.waitingOnOthersTitle', { defaultValue: 'Waiting on your team' })
      : t('dashboard.needsDecision', { defaultValue: 'Needs your decision' });

  const renderEyebrow = (item: PreviewDecisionItem) => {
    if (item.kind === 'approval') {
      return t('dashboard.approvalEyebrow', {
        project: item.projectName,
        defaultValue: 'APPROVAL · {{project}}',
      });
    }
    if (item.kind === 'change_request') {
      return t('dashboard.requestEyebrow', {
        project: item.projectName,
        defaultValue: 'REQUEST · {{project}}',
      });
    }
    if (item.kind === 'message') {
      return item.projectName
        ? t('dashboard.messageEyebrow', {
            project: item.projectName,
            defaultValue: 'MESSAGE · {{project}}',
          })
        : t('dashboard.messageEyebrowGeneral', { defaultValue: 'MESSAGE' });
    }
    return t('dashboard.invoiceEyebrow', { defaultValue: 'INVOICES' });
  };

  const renderBadge = (item: PreviewDecisionItem) => {
    if (item.kind === 'approval') {
      return item.isTheirDecision ? (
        <Tag color="orange" style={{ marginInlineEnd: 0 }}>
          {t('dashboard.approve', { defaultValue: 'Approve' })}
        </Tag>
      ) : (
        <Tag style={{ marginInlineEnd: 0 }}>
          {t('dashboard.badgeAwaitingApproval', { defaultValue: 'Awaiting approval' })}
        </Tag>
      );
    }
    if (item.kind === 'change_request') {
      return (
        <Tag color="red" style={{ marginInlineEnd: 0 }}>
          {t('dashboard.reply', { defaultValue: 'Reply' })}
        </Tag>
      );
    }
    if (item.kind === 'message') {
      return (
        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
          {t('dashboard.badgeUnread', { defaultValue: 'Unread' })}
        </Tag>
      );
    }
    return (
      <Tag color="volcano" style={{ marginInlineEnd: 0 }}>
        {t('dashboard.badgeInvoiceDue', { defaultValue: 'Unpaid' })}
      </Tag>
    );
  };

  const renderMeta = (item: PreviewDecisionItem) => {
    if (item.kind === 'invoice') {
      return t('dashboard.invoiceBalanceSubtitle', { defaultValue: 'Unpaid invoices balance' });
    }
    if (item.kind === 'approval') {
      if (!item.isTheirDecision) {
        return item.approverName
          ? t('dashboard.waitingFor', {
              name: item.approverName,
              defaultValue: 'Waiting for {{name}}',
            })
          : item.subtitle;
      }
      if (item.requestedBy) {
        return t('dashboard.approvalSentBy', {
          sender: item.requestedBy,
          date: formatPortalDate(item.requestedAt, i18n.language) ?? '',
          defaultValue: 'Sent by {{sender}} on {{date}}',
        });
      }
    }
    return item.subtitle;
  };

  return (
    <section
      aria-label={heading}
      style={{ marginBottom: GRID_GAP }}
    >
      <Flex align="center" gap={8} style={{ marginBottom: 10 }}>
        <Typography.Text strong style={{ fontSize: 15 }}>
          {heading}
        </Typography.Text>
        {items.length > 0 && (
          <Tag color={hasActionable ? 'orange' : undefined} style={{ marginInlineEnd: 0 }}>
            {items.length}
          </Tag>
        )}
      </Flex>
      {items.length === 0 ? (
        <Card size="small">
          <Flex align="center" gap={12} style={{ padding: '4px 2px' }}>
            <CheckCircleOutlined
              aria-hidden
              style={{ fontSize: 22, color: token.colorSuccess, flexShrink: 0 }}
            />
            <Flex vertical gap={2} style={{ minWidth: 0 }}>
              <Typography.Text strong>
                {t('dashboard.caughtUpTitle', { defaultValue: "You're all caught up" })}
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                {canApprove
                  ? t('dashboard.noDecisions', { defaultValue: 'Nothing needs your decision right now.' })
                  : t('dashboard.caughtUpBodyReadOnly', { defaultValue: 'Nothing is waiting for you right now.' })}
              </Typography.Text>
            </Flex>
          </Flex>
        </Card>
      ) : (
        <Flex vertical gap={10}>
          {items.map(item => (
            <Card key={item.key} size="small">
              <Flex vertical gap={8}>
                <Flex justify="space-between" align="flex-start" wrap="wrap" gap={8}>
                  <Flex align="flex-start" gap={10} style={{ minWidth: 0 }}>
                    <span
                      aria-hidden
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 28,
                        height: 28,
                        borderRadius: 6,
                        background: token.colorFillTertiary,
                        color: token.colorTextSecondary,
                        flexShrink: 0,
                        fontSize: 14,
                        marginTop: 2,
                      }}
                    >
                      {DECISION_KIND_ICONS[item.kind]}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <Typography.Text
                        type="secondary"
                        style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.4, textTransform: 'uppercase' }}
                      >
                        {renderEyebrow(item)}
                      </Typography.Text>
                      <Typography.Title level={5} style={{ margin: '2px 0 0', fontSize: 15 }}>
                        {item.title}
                      </Typography.Title>
                      <Flex align="center" gap={6} wrap="wrap" style={{ marginTop: 4 }}>
                        {renderBadge(item)}
                        <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                          {renderMeta(item)}
                        </Typography.Text>
                      </Flex>
                    </div>
                  </Flex>
                  {item.dueDate && <DueTag date={item.dueDate} />}
                </Flex>
                <Flex gap={8} wrap="wrap" align="center">
                  {item.kind === 'approval' && item.isTheirDecision && (
                    <>
                      <Button type="primary" size="small" onClick={onPreviewAction}>
                        {t('dashboard.approveAction', { defaultValue: 'Approve' })}
                      </Button>
                      <Button size="small" onClick={onPreviewAction}>
                        {t('dashboard.requestChangesAction', { defaultValue: 'Request changes' })}
                      </Button>
                    </>
                  )}
                  {item.kind === 'approval' && !item.isTheirDecision && (
                    <Tag style={{ marginInlineEnd: 0 }}>
                      {t('approvals.viewOnly', { defaultValue: 'View only for you' })}
                    </Tag>
                  )}
                  <Button size="small" onClick={onPreviewAction}>
                    {t('dashboard.viewDetailsAction', { defaultValue: 'View details' })}
                  </Button>
                </Flex>
              </Flex>
            </Card>
          ))}
        </Flex>
      )}
    </section>
  );
};

interface WidgetBodyProps {
  sections: ProjectSections;
  widget: DashboardWidgetInstance;
  dashboard: ClientDashboardView;
  canApprove: boolean;
  approvalCanDecide: Map<string, boolean>;
}

const WidgetBody = ({ sections, widget, dashboard, canApprove, approvalCanDecide }: WidgetBodyProps) => {
  switch (widget.type) {
    case 'tile-active-projects':
      return <ActiveProjectsTile dashboard={dashboard} />;
    case 'tile-pending-actions':
      return <PendingActionsTile dashboard={dashboard} />;
    case 'tile-upcoming-milestones':
      return <UpcomingMilestonesTile dashboard={dashboard} />;
    case 'tile-unpaid':
      return <UnpaidTile dashboard={dashboard} />;
    case 'needs-action':
      return (
        <NeedsActionCard
          dashboard={dashboard}
          canApprove={canApprove}
          approvalCanDecide={approvalCanDecide}
        />
      );
    case 'upcoming-milestones':
      return <UpcomingMilestonesCard dashboard={dashboard} />;
    case 'projects':
      return <ProjectsWidget sections={sections} dashboard={dashboard} settings={widget.settings} />;
    case 'recent-activity':
      return <RecentActivityCard dashboard={dashboard} />;
    case 'chart-projects-by-status':
      return <ProjectsByStatusChart projects={dashboard.projects} />;
    case 'chart-project-progress':
      return <ProjectProgressChart projects={dashboard.projects} />;
    case 'chart-open-items':
      return <OpenItemsChart projects={dashboard.projects} />;
    default:
      return null;
  }
};

const ActiveProjectsTile = ({ dashboard }: { dashboard: ClientDashboardView }) => {
  const { t } = useTranslation('client-portal-v2-preview');
  return <StatTile label={t('dashboard.activeProjects', { defaultValue: 'Active projects' })} value={dashboard.active_projects} />;
};

const PendingActionsTile = ({ dashboard }: { dashboard: ClientDashboardView }) => {
  const { t } = useTranslation('client-portal-v2-preview');
  return (
    <StatTile
      label={t('dashboard.pendingActions', { defaultValue: 'Pending actions' })}
      value={dashboard.pending_actions}
      tone={dashboard.pending_actions > 0 ? 'warning' : undefined}
      sub={
        dashboard.pending_actions > 0
          ? t('dashboard.waitingOnYou', { defaultValue: 'Waiting on you' })
          : t('dashboard.nothingWaiting', { defaultValue: 'Nothing waiting' })
      }
    />
  );
};

const UpcomingMilestonesTile = ({ dashboard }: { dashboard: ClientDashboardView }) => {
  const { t, i18n } = useTranslation('client-portal-v2-preview');
  const next = dashboard.upcoming_milestones[0];
  return (
    <StatTile
      label={t('dashboard.upcomingMilestones', { defaultValue: 'Upcoming milestones' })}
      value={dashboard.upcoming_milestones.length}
      tone="success"
      sub={
        next
          ? t('dashboard.nextMilestone', {
              date: formatPortalDate(next.target_date, i18n.language) ?? '',
              defaultValue: 'Next: {{date}}',
            })
          : undefined
      }
    />
  );
};

const UnpaidTile = ({ dashboard }: { dashboard: ClientDashboardView }) => {
  const { t } = useTranslation('client-portal-v2-preview');
  return (
    <StatTile
      label={t('dashboard.unpaid', { defaultValue: 'Unpaid amount' })}
      value={formatMoneyTotals(dashboard.unpaid_by_currency ?? []).join(' · ')}
    />
  );
};

const NeedsActionCard = ({
  dashboard,
  canApprove,
  approvalCanDecide,
}: {
  dashboard: ClientDashboardView;
  canApprove: boolean;
  approvalCanDecide: Map<string, boolean>;
}) => {
  const { t } = useTranslation('client-portal-v2-preview');
  const { token } = theme.useToken();
  return (
    <Card
      title={
        <Flex gap={8} align="center">
          {t('dashboard.needsAction', { defaultValue: 'Needs your action' })}
          {dashboard.needs_action.length > 0 && <Tag color="orange">{dashboard.needs_action.length}</Tag>}
        </Flex>
      }
      style={CARD_FILL}
      styles={CARD_BODY_SCROLL}
    >
      {dashboard.needs_action.map(item => (
        <ActionRow
          key={`${item.kind}-${item.id}`}
          icon={item.kind === 'approval' ? <AuditOutlined /> : <SwapOutlined />}
          title={decodeHtmlEntities(item.title)}
          subtitle={`${item.ref_no} · ${decodeHtmlEntities(item.project_name)}`}
          right={
            <>
              {item.due_date && <DueTag date={item.due_date} />}
              {item.kind === 'approval' ? (
                approvalCanDecide.get(item.id) ? (
                  <Tag color="orange">{t('dashboard.approve', { defaultValue: 'Approve' })}</Tag>
                ) : (
                  <Tag>{t('dashboard.viewOnly', { defaultValue: 'View only' })}</Tag>
                )
              ) : (
                <Tag color="red">{t('dashboard.reply', { defaultValue: 'Reply' })}</Tag>
              )}
            </>
          }
        />
      ))}
      {dashboard.needs_action.length === 0 && (
        <Typography.Text type="secondary">
          {canApprove
            ? t('dashboard.allCaughtUp', { defaultValue: 'You are all caught up.' })
            : t('dashboard.nothingForYou', { defaultValue: 'Nothing needs your action right now.' })}
        </Typography.Text>
      )}
      {(dashboard.waiting_on_others?.length ?? 0) > 0 && (
        <div style={{ marginTop: 12, paddingTop: 8, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
          <Typography.Text type="secondary" strong style={{ fontSize: token.fontSizeSM, letterSpacing: 0.4 }}>
            {t('dashboard.waitingOnOthers', { defaultValue: 'WAITING ON SOMEONE ELSE' })}
          </Typography.Text>
          {dashboard.waiting_on_others.map(item => (
            <ActionRow
              key={item.id}
              icon={<AuditOutlined />}
              title={decodeHtmlEntities(item.title)}
              subtitle={t('dashboard.waitingFor', { name: item.waiting_for, defaultValue: 'Waiting for {{name}}' })}
              right={<ApprovalStatusTag status="awaiting" />}
            />
          ))}
        </div>
      )}
    </Card>
  );
};

const UpcomingMilestonesCard = ({ dashboard }: { dashboard: ClientDashboardView }) => {
  const { t, i18n } = useTranslation('client-portal-v2-preview');
  const { token } = theme.useToken();
  return (
    <Card
      title={t('dashboard.upcomingMilestones', { defaultValue: 'Upcoming milestones' })}
      style={CARD_FILL}
      styles={CARD_BODY_SCROLL}
    >
      {dashboard.upcoming_milestones.map(milestone => (
        <ActionRow
          key={milestone.id}
          icon={<FlagOutlined />}
          title={decodeHtmlEntities(milestone.name)}
          subtitle={decodeHtmlEntities(milestone.project_name)}
          right={
            <Flex vertical align="flex-end" gap={2}>
              <Typography.Text style={{ fontSize: token.fontSizeSM }}>
                {formatPortalDate(milestone.target_date, i18n.language)}
              </Typography.Text>
              <MilestoneStatusTag status={milestone.status as Parameters<typeof MilestoneStatusTag>[0]['status']} />
            </Flex>
          }
        />
      ))}
      {dashboard.upcoming_milestones.length === 0 && (
        <Typography.Text type="secondary">
          {t('dashboard.noUpcoming', { defaultValue: 'No upcoming milestones are shared with you.' })}
        </Typography.Text>
      )}
    </Card>
  );
};

const RecentActivityCard = ({ dashboard }: { dashboard: ClientDashboardView }) => {
  const { t, i18n } = useTranslation('client-portal-v2-preview');
  const activity = dashboard.recent_activity ?? [];
  return (
    <Card title={t('dashboard.recentActivity', { defaultValue: 'Recent activity' })} style={CARD_FILL} styles={CARD_BODY_SCROLL}>
      {activity.map(item => (
        <ActionRow
          key={item.id}
          title={<span style={{ fontWeight: 400 }}>{item.text}</span>}
          right={
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {formatPortalDateTime(item.at, i18n.language)}
            </Typography.Text>
          }
        />
      ))}
      {activity.length === 0 && (
        <Typography.Text type="secondary">{t('dashboard.noActivity', { defaultValue: 'No recent activity.' })}</Typography.Text>
      )}
    </Card>
  );
};

// ─── Phone projects list (mirrors worklenz-client-portal MobileProjectsList) ───────────────────

const MobileProjectsSection = ({
  projects,
  onOpenProject,
}: {
  projects: ClientProjectView[];
  onOpenProject?: (projectId: string) => void;
}) => {
  const { t } = useTranslation('client-portal-v2-preview');
  const { token } = theme.useToken();

  return (
    <section aria-label={t('dashboard.yourProjects', { defaultValue: 'Your projects' })}>
      <Flex justify="space-between" align="center" style={{ marginBottom: 10 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>
          {t('dashboard.yourProjects', { defaultValue: 'Your projects' })}
        </Typography.Title>
      </Flex>
      {projects.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('dashboard.noProjects', { defaultValue: 'No projects are assigned to this user.' })}
        />
      ) : (
        <Flex vertical gap={10}>
          {projects.map(project => {
            const openItems = (project.open_approvals ?? 0) + (project.open_change_requests ?? 0);
            return (
              <PreviewListCard
                key={project.id}
                title={decodeHtmlEntities(project.name)}
                extra={
                  <>
                    <ClientProjectStatusTag status={project.status} />
                    <RightOutlined aria-hidden style={{ fontSize: 11, color: token.colorTextTertiary }} />
                  </>
                }
                onClick={onOpenProject ? () => onOpenProject(project.id) : undefined}
              >
                {project.progress !== null && (
                  <Progress
                    percent={project.progress}
                    size="small"
                    strokeColor={project.color ?? undefined}
                    showInfo={false}
                    style={{ margin: 0 }}
                  />
                )}
                <Flex justify="space-between" align="center" gap={8} wrap="wrap">
                  {project.progress !== null && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t('dashboard.percentDone', {
                        percent: project.progress,
                        defaultValue: '{{percent}}% done',
                      })}
                    </Typography.Text>
                  )}
                  {openItems > 0 && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t('dashboard.openItemsCount', {
                        count: openItems,
                        defaultValue: '{{count}} open',
                      })}
                    </Typography.Text>
                  )}
                </Flex>
              </PreviewListCard>
            );
          })}
        </Flex>
      )}
    </section>
  );
};

// ─── Your projects ────────────────────────────────────────────────────────────────────────────

interface ProjectsWidgetProps {
  sections: ProjectSections;
  dashboard: ClientDashboardView;
  settings?: DashboardWidgetInstance['settings'];
}

const ProjectsWidget = ({ sections, dashboard, settings }: ProjectsWidgetProps) => {
  const { t } = useTranslation('client-portal-v2-preview');
  const ids = settings?.projectIds ?? 'all';
  const projects = ids === 'all' ? dashboard.projects : dashboard.projects.filter(project => ids.includes(project.id));
  const fields = settings?.cardFields ?? DEFAULT_CARD_FIELDS;
  const isCompact = settings?.view === 'compact';

  return (
    <Card title={t('dashboard.yourProjects', { defaultValue: 'Your projects' })} style={CARD_FILL} styles={CARD_BODY_SCROLL}>
      {projects.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('dashboard.noProjects', { defaultValue: 'No projects are assigned to this user.' })}
        />
      ) : (
        <div
          style={{
            display: 'grid',
            gap: 16,
            gridTemplateColumns: isCompact ? 'minmax(0, 1fr)' : 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))',
          }}
        >
          {projects.map(project => (
            <ProjectCard
              key={project.id}
              project={project}
              sections={sections}
              fields={fields}
              isCompact={isCompact}
              nextMilestone={dashboard.upcoming_milestones.find(milestone => milestone.project_id === project.id)?.name}
            />
          ))}
        </div>
      )}
    </Card>
  );
};

interface ProjectCardProps {
  sections: ProjectSections;
  project: ClientProjectView;
  fields: string[];
  isCompact: boolean;
  nextMilestone?: string;
}

const ProjectCard = ({ sections, project, fields, isCompact, nextMilestone }: ProjectCardProps) => {
  const { t, i18n } = useTranslation('client-portal-v2-preview');
  const { token } = theme.useToken();
  const has = (field: string) => fields.includes(field) && (project.progress !== null || !PROGRESS_CARD_FIELDS.includes(field));
  const dash = '—';

  const rows: Array<[string, ReactNode]> = [];
  if (has('phase')) rows.push([t('dashboard.currentPhase', { defaultValue: 'Current phase' }), project.phase ?? dash]);
  if (has('nextMilestone')) rows.push([t('dashboard.nextMilestoneLabel', { defaultValue: 'Next milestone' }), nextMilestone ?? dash]);
  if (has('expectedCompletion')) {
    rows.push([
      t('dashboard.expectedCompletion', { defaultValue: 'Expected completion' }),
      formatPortalDate(project.expected_completion, i18n.language) ?? dash,
    ]);
  }
  if (has('openItems')) {
    rows.push([
      t('dashboard.openItemsLabel', { defaultValue: 'Open approvals / change requests' }),
      `${project.open_approvals ?? 0} / ${project.open_change_requests ?? 0}`,
    ]);
  }
  if (has('sharedCounts')) {
    const { milestones, tasks, files } = project.shared_counts;
    if (sections.progress && sections.tasks && sections.files) {
      rows.push([t('dashboard.sharedLabel', { defaultValue: 'Shared milestones / tasks / files' }), `${milestones} / ${tasks} / ${files}`]);
    } else {
      if (sections.progress) rows.push([t('project.milestones', { defaultValue: 'Milestones' }), milestones]);
      if (sections.tasks) rows.push([t('project.tasks', { defaultValue: 'Tasks' }), tasks]);
      if (sections.files) rows.push([t('project.files', { defaultValue: 'Files' }), files]);
    }
  }

  return (
    <Card size={isCompact ? 'small' : 'default'} style={{ height: '100%' }}>
      <Flex justify="space-between" align="flex-start" gap={8}>
        <Typography.Text strong>{decodeHtmlEntities(project.name)}</Typography.Text>
        {has('status') && <ClientProjectStatusTag status={project.status} />}
      </Flex>
      {has('progress') && (
        <Progress percent={project.progress ?? 0} strokeColor={project.color ?? undefined} style={{ margin: isCompact ? '4px 0' : '12px 0' }} />
      )}
      {rows.map(([label, value]) => (
        <Flex key={label} justify="space-between" gap={12} style={{ padding: '3px 0', fontSize: token.fontSizeSM }}>
          <Typography.Text type="secondary">{label}</Typography.Text>
          <Typography.Text style={{ textAlign: 'right' }}>{value}</Typography.Text>
        </Flex>
      ))}
    </Card>
  );
};

// ─── Charts (colours come from the theme tokens so both themes read well) ─────────────────────

const ChartCard = ({ title, isEmpty, children }: { title: string; isEmpty: boolean; children: ReactNode }) => {
  const { t } = useTranslation('client-portal-v2-preview');
  return (
    <Card title={title} style={CARD_FILL} styles={{ body: { flex: 1, minHeight: 0, padding: 12, position: 'relative' } }}>
      {isEmpty ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('dashboard.noChartData', { defaultValue: 'Nothing to chart yet.' })} />
      ) : (
        children
      )}
    </Card>
  );
};

const ProjectsByStatusChart = ({ projects }: { projects: ClientProjectView[] }) => {
  const { t } = useTranslation('client-portal-v2-preview');
  const { token } = theme.useToken();
  const statuses = [
    { key: 'on_track', label: t('status.onTrack', { defaultValue: 'On track' }), color: token.colorSuccess },
    { key: 'at_risk', label: t('status.atRisk', { defaultValue: 'At risk' }), color: token.colorWarning },
    { key: 'on_hold', label: t('status.onHold', { defaultValue: 'On hold' }), color: token.colorTextQuaternary },
    { key: 'completed', label: t('status.completed', { defaultValue: 'Completed' }), color: token.colorPrimary },
  ]
    .map(status => ({ ...status, value: projects.filter(project => project.status === status.key).length }))
    .filter(status => status.value > 0);

  return (
    <ChartCard title={t('dashboard.projectsByStatus', { defaultValue: 'Projects by status' })} isEmpty={statuses.length === 0}>
      <Doughnut
        data={{
          labels: statuses.map(status => status.label),
          datasets: [
            { data: statuses.map(status => status.value), backgroundColor: statuses.map(status => status.color), borderColor: token.colorBgContainer },
          ],
        }}
        options={{
          maintainAspectRatio: false,
          cutout: '55%',
          plugins: { legend: { position: 'bottom', labels: { color: token.colorText } } },
        }}
      />
    </ChartCard>
  );
};

const ProjectProgressChart = ({ projects }: { projects: ClientProjectView[] }) => {
  const { t } = useTranslation('client-portal-v2-preview');
  const { token } = theme.useToken();
  return (
    <ChartCard title={t('dashboard.projectProgress', { defaultValue: 'Project progress' })} isEmpty={projects.length === 0}>
      <Bar
        data={{
          labels: projects.map(project => decodeHtmlEntities(project.name)),
          datasets: [
            {
              data: projects.map(project => project.progress ?? 0),
              backgroundColor: projects.map(project => project.color ?? token.colorPrimary),
              borderRadius: 4,
            },
          ],
        }}
        options={{
          indexAxis: 'y',
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { min: 0, max: 100, grid: { color: token.colorBorderSecondary }, ticks: { color: token.colorTextTertiary, callback: value => `${value}%` } },
            y: { grid: { display: false }, ticks: { color: token.colorTextTertiary } },
          },
        }}
      />
    </ChartCard>
  );
};

const OpenItemsChart = ({ projects }: { projects: ClientProjectView[] }) => {
  const { t } = useTranslation('client-portal-v2-preview');
  const { token } = theme.useToken();
  const rows = projects.filter(project => (project.open_approvals ?? 0) + (project.open_change_requests ?? 0) > 0);
  return (
    <ChartCard title={t('dashboard.openItems', { defaultValue: 'Open items by project' })} isEmpty={rows.length === 0}>
      <Bar
        data={{
          labels: rows.map(project => decodeHtmlEntities(project.name)),
          datasets: [
            { label: t('dashboard.approvals', { defaultValue: 'Approvals' }), data: rows.map(project => project.open_approvals ?? 0), backgroundColor: token.colorWarning },
            {
              label: t('dashboard.changeRequests', { defaultValue: 'Change requests' }),
              data: rows.map(project => project.open_change_requests ?? 0),
              backgroundColor: token.colorPrimary,
            },
          ],
        }}
        options={{
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom', labels: { color: token.colorText } } },
          scales: {
            x: { stacked: true, grid: { display: false }, ticks: { color: token.colorTextTertiary } },
            y: { stacked: true, beginAtZero: true, grid: { color: token.colorBorderSecondary }, ticks: { color: token.colorTextTertiary, precision: 0 } },
          },
        }}
      />
    </ChartCard>
  );
};
