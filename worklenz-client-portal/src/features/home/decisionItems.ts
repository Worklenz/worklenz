import { decodeHtmlEntities } from '@/utils/html-entities';
import { formatMoneyByCurrency } from '@/utils/money';
import { targetPath } from '@/utils/targets';
import type { ClientApprovalV2, ClientChangeRequestV2, ClientDashboardV2, ClientThreadV2 } from '@/types/v2';

export type DecisionItemKind = 'approval' | 'change_request' | 'message' | 'invoice';

export interface DecisionItem {
  key: string;
  kind: DecisionItemKind;
  title: string;
  subtitle: string;
  to: string;
  dueDate: string | null;
  sortTimestamp: number | null;
  /** True when the signed-in user can act on this item directly. */
  isTheirDecision: boolean;
  /** For read-only awaiting approvals, names the approver if known. */
  approverName?: string;
}

const KIND_PRIORITY: Record<DecisionItemKind, number> = {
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

export interface BuildDecisionItemsInput {
  dashboard: ClientDashboardV2;
  approvals: ClientApprovalV2[];
  changeRequests: ClientChangeRequestV2[];
  threads: ClientThreadV2[];
  invoicesVisible: boolean;
  locale: string;
}

/**
 * Combines existing v2 endpoint payloads into a single "Needs your decision" list,
 * sorted soonest due first. Undated items follow in deterministic order.
 */
export const buildDecisionItems = ({
  dashboard,
  approvals,
  changeRequests,
  threads,
  invoicesVisible,
  locale,
}: BuildDecisionItemsInput): DecisionItem[] => {
  const items: DecisionItem[] = [];

  for (const approval of approvals) {
    if (approval.status !== 'awaiting') continue;
    items.push({
      key: `approval-${approval.id}`,
      kind: 'approval',
      title: decodeHtmlEntities(approval.title),
      subtitle: `${approval.ref_no} · ${decodeHtmlEntities(approval.project_name)}`,
      to: `/approvals/${approval.id}`,
      dueDate: approval.due_date,
      sortTimestamp: toTimestamp(approval.requested_at ?? approval.updated_at),
      isTheirDecision: approval.can_decide,
      approverName: approval.approver_name,
    });
  }

  for (const request of changeRequests) {
    if (!request.needs_your_reply) continue;
    items.push({
      key: `cr-${request.id}`,
      kind: 'change_request',
      title: decodeHtmlEntities(request.title),
      subtitle: `${request.cr_no} · ${decodeHtmlEntities(request.project_name)}`,
      to: `/change-requests/${request.id}`,
      dueDate: null,
      sortTimestamp: toTimestamp(request.updated_at ?? request.submitted_at),
      isTheirDecision: true,
    });
  }

  for (const thread of threads) {
    if (!thread.unread) continue;
    const lastMessage = thread.messages[thread.messages.length - 1];
    items.push({
      key: `thread-${thread.id}`,
      kind: 'message',
      title: decodeHtmlEntities(thread.context.label),
      subtitle: thread.project_name ? decodeHtmlEntities(thread.project_name) : '',
      to: targetPath({ page: 'thread', projectId: thread.project_id, id: thread.id }),
      dueDate: null,
      sortTimestamp: toTimestamp(lastMessage?.at),
      isTheirDecision: true,
    });
  }

  const unpaid = dashboard.unpaid_by_currency ?? [];
  if (invoicesVisible && unpaid.some(entry => entry.amount > 0)) {
    items.push({
      key: 'invoices-unpaid',
      kind: 'invoice',
      title: formatMoneyByCurrency(unpaid, locale),
      subtitle: '',
      to: '/invoices',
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
      return KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
    }
    if (aDue !== null) return -1;
    if (bDue !== null) return 1;

    // Actionable items come ahead of read-only items when neither has a due date.
    if (a.isTheirDecision !== b.isTheirDecision) return a.isTheirDecision ? -1 : 1;

    if (a.kind !== b.kind) return KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];

    if (a.sortTimestamp !== null && b.sortTimestamp !== null && a.sortTimestamp !== b.sortTimestamp) {
      return a.sortTimestamp - b.sortTimestamp;
    }
    return a.title.localeCompare(b.title);
  });
};
