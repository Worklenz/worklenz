import { systemDiscussionScope } from "./discussion-access";
import { countThreadTotals } from "./discussions.service";
import { Queryable } from "./types";

export interface PortalCounts {
  /** Approvals awaiting a client decision. */
  awaiting_approvals: number;
  /** Change requests that need staff review (Submitted + Under Review). */
  review_change_requests: number;
  /** Discussion threads with unread client messages for this staff user. */
  unread_threads: number;
  /** The Inbox badge: everything the Inbox lists as waiting on staff. */
  inbox_waiting: number;
}

/**
 * The sidebar badges, from one request. Unread is per staff user; the rest cover every client, or only
 * `clientIds` when given.
 */
export async function getPortalCounts(
  q: Queryable,
  teamId: string,
  userId: string,
  clientIds: string[] | null = null
): Promise<PortalCounts> {
  const result = await q.query(
    `SELECT
       (SELECT COUNT(*)::int FROM client_portal_approvals a
         JOIN clients ac ON ac.id = a.client_id AND ac.deleted_at IS NULL AND ($2::uuid[] IS NULL OR ac.id = ANY($2::uuid[]))
         WHERE a.organization_team_id = $1 AND a.status = 'awaiting') AS awaiting_approvals,
       (SELECT COUNT(*)::int FROM client_portal_change_requests r
         JOIN clients rc ON rc.id = r.client_id AND rc.deleted_at IS NULL AND ($2::uuid[] IS NULL OR rc.id = ANY($2::uuid[]))
         WHERE r.organization_team_id = $1 AND r.status IN ('submitted', 'under_review')) AS review_change_requests,
       (SELECT COUNT(*)::int FROM client_portal_approvals fa
         JOIN clients fac ON fac.id = fa.client_id AND fac.deleted_at IS NULL AND ($2::uuid[] IS NULL OR fac.id = ANY($2::uuid[]))
         WHERE fa.organization_team_id = $1 AND fa.status = 'changes_requested') AS changes_requested_approvals,
       (SELECT COUNT(*)::int FROM client_portal_change_requests fr
         JOIN clients frc ON frc.id = fr.client_id AND frc.deleted_at IS NULL AND ($2::uuid[] IS NULL OR frc.id = ANY($2::uuid[]))
         WHERE fr.organization_team_id = $1 AND fr.status = 'approved') AS approved_change_requests`,
    [teamId, clientIds]
  );
  const row = result.rows[0] ?? {};
  const threads = await countThreadTotals(q, systemDiscussionScope(teamId, userId), clientIds);
  return {
    awaiting_approvals: row.awaiting_approvals ?? 0,
    review_change_requests: row.review_change_requests ?? 0,
    unread_threads: threads.unread,
    inbox_waiting:
      (row.review_change_requests ?? 0) +
      (row.approved_change_requests ?? 0) +
      (row.changes_requested_approvals ?? 0) +
      threads.needsReply,
  };
}
