import { PoolClient } from "pg";
import db from "../config/db";
import { isSelfHostedDeployment } from "../shared/deployment-mode";
import { emitOrgEntitlementsUpdated } from "../shared/entitlements/entitlements-events";
import { UNLIMITED } from "../shared/entitlements/feature-registry";
import { ILegacyPlanSnapshot } from "../shared/entitlements/legacy-plan-sources";
import { resolveEntitlements } from "../shared/entitlements/resolve-entitlements";
import { log_error } from "../shared/utils";

export const RESTRICTED_BY_RELEASE_TAG = "ltd_upgrade_v2";

function getGraceDays(): number {
  const parsed = Number(process.env.DOWNGRADE_GRACE_DAYS ?? 7);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 7;
}

export interface IOrgMemberSeatInfo {
  email: string;
  name: string | null;
  is_owner: boolean;
  is_admin: boolean;
  is_read_only: boolean;
  latest_created_at: Date | string | null;
}

export interface IDowngradeResult {
  overLimit: boolean;
  activeCount: number;
  seatLimit: number | null;
  graceEndsAt: Date | string | null;
  restrictedCount: number;
  /** True when this pass restricted or restored any membership. */
  membersChanged: boolean;
}

export interface IMemberOverageInfo {
  isOverLimit: boolean;
  seatLimit: number | null;
  activeCount: number;
  overageCount: number;
  graceEndsAt: Date | string | null;
  downgradeReason: string | null;
  retainedEmails: string[] | null;
  members: IOrgMemberSeatInfo[];
}

async function withClient<T>(
  externalClient: PoolClient | undefined,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  if (externalClient) {
    return fn(externalClient);
  }
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function getOrgPlanSnapshot(
  client: Pick<typeof db, "query">,
  ownerId: string,
  lock = false
): Promise<{
  retainedEmails: string[] | null;
  snapshot: ILegacyPlanSnapshot | null;
  downgradeGraceEndsAt: Date | string | null;
  downgradeReason: string | null;
}> {
  const res = await client.query(
    `SELECT
       o.subscription_status,
       (SELECT key FROM sys_license_types WHERE id = o.license_type_id) AS subscription_type,
       o.business_plan_override,
       o.team_member_limit_override,
       o.downgrade_grace_ends_at,
       o.downgrade_reason,
       o.downgrade_retained_emails,
       pt.tier_name AS active_plan_trial,
       pt.trial_end_date AS plan_trial_end_date,
       lus.plan_name,
       lus.billing_provider,
       lus.quantity::INT AS quantity,
       ltd.redeemed_codes_count,
       ltd.ltd_users,
       (ltd.redeemed_codes_count > 0) AS is_ltd
     FROM organizations o
     CROSS JOIN LATERAL (
       SELECT COUNT(*)::INT AS redeemed_codes_count,
              SUM(team_members_limit)::INT AS ltd_users
       FROM licensing_coupon_codes
       WHERE redeemed_by = o.user_id
         AND is_redeemed IS TRUE
         AND is_refunded IS FALSE
     ) ltd
     LEFT JOIN LATERAL (
       SELECT lpt.tier_name, pt.trial_end_date
       FROM licensing_plan_trials pt
       JOIN licensing_plan_tiers lpt ON lpt.id = pt.plan_tier_id
       WHERE pt.user_id = o.user_id
         AND pt.is_active = TRUE
         AND pt.trial_end_date > NOW()
       ORDER BY pt.trial_end_date DESC
       LIMIT 1
     ) pt ON TRUE
     LEFT JOIN LATERAL (
       SELECT lpp.name AS plan_name, lus.billing_provider, lus.quantity
       FROM licensing_user_subscriptions lus
       JOIN licensing_pricing_plans lpp ON lpp.id = lus.plan_id
       WHERE lus.user_id = o.user_id
         AND lus.active IS TRUE
         AND COALESCE(lus.status, '') IN ('active', 'trialing', 'past_due')
       ORDER BY NULLIF(lus.next_bill_date, '')::DATE DESC NULLS LAST, lus.event_time DESC NULLS LAST
       LIMIT 1
     ) lus ON TRUE
     WHERE o.user_id = $1
     LIMIT 1 ${lock ? "FOR UPDATE OF o" : ""}`,
    [ownerId]
  );

  const row = res.rows[0];
  if (!row) {
    return { retainedEmails: null, snapshot: null, downgradeGraceEndsAt: null, downgradeReason: null };
  }

  let subscriptionType = row.subscription_type;
  if (row.active_plan_trial === "BUSINESS_LARGE") {
    subscriptionType = "BUSINESS_TRIAL";
  } else if (row.active_plan_trial === "ENTERPRISE") {
    subscriptionType = "ENTERPRISE_TRIAL";
  } else if (row.active_plan_trial) {
    subscriptionType = "PLAN_TRIAL";
  }

  return {
    retainedEmails: row.downgrade_retained_emails ?? null,
    snapshot: {
      subscription_type: subscriptionType,
      subscription_status: row.subscription_status,
      plan_name: row.plan_name,
      business_plan_override: row.business_plan_override,
      team_member_limit_override: row.team_member_limit_override,
      active_plan_trial: row.active_plan_trial,
      plan_trial_end_date: row.plan_trial_end_date,
      is_ltd: row.is_ltd,
      redeemed_codes_count: row.redeemed_codes_count,
      ltd_users: row.ltd_users,
      appsumo_business_eligible: row.is_ltd && row.redeemed_codes_count >= 5,
      quantity: row.quantity,
      billing_provider: row.billing_provider,
    },
    downgradeGraceEndsAt: row.downgrade_grace_ends_at,
    downgradeReason: row.downgrade_reason,
  };
}

export async function getOrgActiveNonGuestMembers(
  client: Pick<typeof db, "query">,
  ownerId: string
): Promise<IOrgMemberSeatInfo[]> {
  const res = await client.query(
    `SELECT
       LOWER(tmiv.email) AS email,
       MAX(tmiv.name) AS name,
       BOOL_OR(COALESCE(r.owner, FALSE) OR t.user_id = tm.user_id) AS is_owner,
       BOOL_OR(COALESCE(r.admin_role, FALSE)) AS is_admin,
       BOOL_OR(COALESCE(tm.is_read_only, FALSE)) AS is_read_only,
       MAX(tm.created_at) AS latest_created_at
     FROM team_member_info_view tmiv
     JOIN teams t ON tmiv.team_id = t.id
     JOIN team_members tm ON tmiv.team_member_id = tm.id
     LEFT JOIN roles r ON r.id = tm.role_id
     WHERE t.user_id = $1
       AND tm.active IS TRUE
       AND tm.user_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
         FROM email_invitations ei_pending
         WHERE ei_pending.team_member_id = tm.id
       )
       AND NOT EXISTS (
         SELECT 1
         FROM project_members pm_guest
         WHERE pm_guest.team_member_id = tm.id
           AND pm_guest.project_access_level_id = (
             SELECT id FROM project_access_levels WHERE key = 'GUEST'
           )
           AND NOT EXISTS (
             SELECT 1
             FROM project_members pm_non_guest
             WHERE pm_non_guest.team_member_id = tm.id
               AND pm_non_guest.project_access_level_id != (
                 SELECT id FROM project_access_levels WHERE key = 'GUEST'
               )
           )
       )
     GROUP BY LOWER(tmiv.email)
     ORDER BY MAX(tm.created_at) DESC, LOWER(tmiv.email) ASC`,
    [ownerId]
  );

  return res.rows;
}

/**
 * Evaluates an organization's active non-guest member count against its current seat limit.
 * The grace deadline only runs while LTD_DOWNGRADE_ENFORCE=true, and is preserved once set.
 * When it has expired, marks excess non-owner/non-admin members read-only across all teams.
 */
export async function applyPlanDowngrade(
  ownerId: string,
  reason: string,
  client?: PoolClient
): Promise<IDowngradeResult> {
  if (!ownerId || isSelfHostedDeployment()) {
    return { overLimit: false, activeCount: 0, seatLimit: null, graceEndsAt: null, restrictedCount: 0, membersChanged: false };
  }

  return withClient(client, async (tx) => {
    const { snapshot, downgradeGraceEndsAt, downgradeReason, retainedEmails } =
      await getOrgPlanSnapshot(tx, ownerId, true);
    const entitlements = resolveEntitlements(snapshot);
    const seatLimit = entitlements.seatLimit;

    const members = await getOrgActiveNonGuestMembers(tx, ownerId);
    const activeCount = members.length;

    if (seatLimit === null || seatLimit === UNLIMITED || activeCount <= seatLimit) {
      let restored = 0;
      if (downgradeGraceEndsAt || downgradeReason || retainedEmails !== null) {
        restored = await clearDowngradeState(tx, ownerId);
      }
      return {
        overLimit: false,
        activeCount,
        seatLimit,
        graceEndsAt: null,
        restrictedCount: 0,
        membersChanged: restored > 0,
      };
    }

    const graceDays = getGraceDays();
    const enforce = process.env.LTD_DOWNGRADE_ENFORCE === "true";
    const graceRes = await tx.query<{ downgrade_grace_ends_at: Date | string | null }>(
      `UPDATE organizations
       SET downgrade_grace_ends_at = CASE WHEN $4::boolean
             THEN COALESCE(downgrade_grace_ends_at, NOW() + ($2 || ' days')::INTERVAL)
           END,
           downgrade_reason = COALESCE(downgrade_reason, $3)
       WHERE user_id = $1
       RETURNING downgrade_grace_ends_at`,
      [ownerId, String(graceDays), reason, enforce]
    );

    const graceEndsAt = graceRes.rows[0]?.downgrade_grace_ends_at ?? null;
    const graceExpired = graceEndsAt ? new Date(graceEndsAt).getTime() <= Date.now() : false;

    if (!enforce || !graceExpired) {
      return {
        overLimit: true,
        activeCount,
        seatLimit,
        graceEndsAt,
        restrictedCount: 0,
        membersChanged: false,
      };
    }

    const privilegedCount = members.filter((m) => m.is_owner || m.is_admin).length;
    const nonPrivileged = members.filter((m) => !m.is_owner && !m.is_admin);
    const remainingSlots = Math.max(0, seatLimit - privilegedCount);
    // The member query sorts newest first. Prefer saved choices, then keep the
    // oldest eligible members when no selection has been made.
    const selected = retainedEmails === null ? null : new Set(retainedEmails);
    const retained = nonPrivileged.filter(m => !selected || selected.has(m.email))
      .reverse().slice(0, remainingSlots);
    const kept = new Set(retained.map(m => m.email));
    const emailsToRestrict = nonPrivileged.filter(m => !kept.has(m.email)).map(m => m.email);

    // Match emails through the view so pending invitees, who count toward seats, are included.
    const restrictedRows = await tx.query(
      `UPDATE team_members tm
       SET is_read_only = TRUE,
           restricted_by_release = $3,
           restricted_at = NOW()
       FROM teams t, team_member_info_view tmiv
       WHERE tm.team_id = t.id
         AND tm.id = tmiv.team_member_id
         AND t.user_id = $1
         AND tm.active IS TRUE
         AND tm.is_read_only IS NOT TRUE
         AND LOWER(tmiv.email) = ANY($2::text[])`,
      [ownerId, emailsToRestrict, RESTRICTED_BY_RELEASE_TAG]
    );

    // A changed selection or larger seat allowance can release a previous hold.
    const releasedRows = await tx.query(
      `UPDATE team_members tm
       SET is_read_only = FALSE, restricted_by_release = NULL, restricted_at = NULL
       FROM teams t, team_member_info_view tmiv
       WHERE tm.team_id = t.id AND tm.id = tmiv.team_member_id AND t.user_id = $1
         AND tm.restricted_by_release = $3 AND NOT (LOWER(tmiv.email) = ANY($2::text[]))`,
      [ownerId, emailsToRestrict, RESTRICTED_BY_RELEASE_TAG]
    );

    return {
      overLimit: true,
      activeCount,
      seatLimit,
      graceEndsAt,
      restrictedCount: emailsToRestrict.length,
      membersChanged: Boolean(restrictedRows?.rowCount || releasedRows?.rowCount),
    };
  });
}

const INVITATION_REEVALUATION_LOCK_TIMEOUT_MS = 3000;
const INVITATION_REEVALUATION_STATEMENT_TIMEOUT_MS = 5000;

/**
 * Runs the downgrade evaluation in its own transaction with database-side deadlines, so a held
 * organization row lock cannot delay a request (signup awaits this). On timeout the database
 * cancels the work and the transaction rolls back.
 */
async function evaluateWithinDeadline(ownerId: string, reason: string): Promise<IDowngradeResult> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)", [
      `${INVITATION_REEVALUATION_LOCK_TIMEOUT_MS}ms`,
      `${INVITATION_REEVALUATION_STATEMENT_TIMEOUT_MS}ms`,
    ]);
    const result = await applyPlanDowngrade(ownerId, reason, client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * When the owner's re-evaluation was requested, or null when none is pending. A database trigger
 * records the request in the transaction that consumes an invitation.
 */
async function getPendingReevaluation(ownerId: string): Promise<string | null> {
  try {
    const result = await db.query(
      "SELECT requested_at::TEXT AS requested_at FROM seat_reevaluation_requests WHERE owner_id = $1",
      [ownerId]
    );
    return result.rows[0]?.requested_at ?? null;
  } catch (error) {
    log_error(error);
    return null;
  }
}

/**
 * Evaluates the owner's seats and clears the pending request. A failed evaluation leaves the
 * request in place to be retried. Never throws.
 */
export async function settleSeatReevaluation(ownerId: string, reason: string): Promise<void> {
  try {
    const requestedAt = await getPendingReevaluation(ownerId);
    const result = await evaluateWithinDeadline(ownerId, reason);
    if (requestedAt) {
      // A request recorded while this ran has a newer time and is kept.
      await db.query(
        "DELETE FROM seat_reevaluation_requests WHERE owner_id = $1 AND requested_at = $2::TIMESTAMPTZ",
        [ownerId, requestedAt]
      );
    }
    if (result.overLimit || result.membersChanged) {
      await emitOrgEntitlementsUpdated(ownerId, reason);
    }
  } catch (error) {
    log_error(error);
  }
}

/** Finishes a re-evaluation that is still pending for the organization owning this team. */
export async function settlePendingSeatReevaluation(teamId: string): Promise<void> {
  try {
    const pending = await db.query(
      `SELECT q.owner_id FROM seat_reevaluation_requests q
       JOIN teams t ON t.user_id = q.owner_id
       WHERE t.id = $1`,
      [teamId]
    );
    const ownerId: string | undefined = pending.rows[0]?.owner_id;
    if (ownerId) await settleSeatReevaluation(ownerId, "invitation_accepted");
  } catch (error) {
    log_error(error);
  }
}

/**
 * Re-evaluates the owning organization's seat usage after a pending invitation was accepted.
 * Pending invitations do not use a seat, so acceptance is the moment the count can pass the limit.
 * Signup passes the new user, because its team id comes from the request: nothing happens unless
 * that user became a member of the team.
 * Never throws: it runs after the acceptance has already succeeded.
 */
export async function reevaluateDowngradeAfterInvitationAccepted(
  teamId: string | null | undefined,
  joinedUserId?: string
): Promise<void> {
  if (!teamId) return;
  try {
    const owner = joinedUserId === undefined
      ? await db.query("SELECT user_id FROM teams WHERE id = $1", [teamId])
      : await db.query(
          `SELECT t.user_id FROM teams t
           JOIN team_members tm ON tm.team_id = t.id
           WHERE t.id = $1 AND tm.user_id = $2`,
          [teamId, joinedUserId]
        );
    const ownerId: string | undefined = owner.rows[0]?.user_id;
    if (ownerId) await settleSeatReevaluation(ownerId, "invitation_accepted");
  } catch (error) {
    log_error(error);
  }
}

/**
 * Same, for a Google/Apple signup. Those claim every invitation addressed to the verified email, so
 * the teams come from the new user's memberships, not from the request.
 */
export async function reevaluateDowngradeAfterInvitedSignup(userId: string): Promise<void> {
  try {
    const joined = await db.query(
      `SELECT tm.team_id FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE tm.user_id = $1 AND t.user_id <> $1`,
      [userId]
    );
    for (const { team_id } of joined.rows) await reevaluateDowngradeAfterInvitationAccepted(team_id, userId);
  } catch (error) {
    log_error(error);
  }
}

/**
 * Returns the organization's current member overage status and active non-guest members.
 */
export async function getMemberOverage(ownerId: string): Promise<IMemberOverageInfo> {
  const { snapshot, downgradeGraceEndsAt, downgradeReason, retainedEmails } = await getOrgPlanSnapshot(db, ownerId);
  const entitlements = resolveEntitlements(snapshot);
  const seatLimit = entitlements.seatLimit;
  const members = await getOrgActiveNonGuestMembers(db, ownerId);
  const activeCount = members.length;
  const isOverLimit = seatLimit !== null && seatLimit !== UNLIMITED && activeCount > seatLimit;
  const overageCount = isOverLimit ? activeCount - (seatLimit as number) : 0;

  return {
    isOverLimit,
    seatLimit,
    activeCount,
    overageCount,
    graceEndsAt: downgradeGraceEndsAt,
    downgradeReason,
    retainedEmails,
    members,
  };
}

/**
 * Allows the organization owner to select up to `seatLimit` members (including owners/admins)
 * to retain full access, syncing `is_read_only` across all teams for `(ownerId, email)`.
 */
export async function selectRetainedMembers(
  ownerId: string,
  retainedEmails: string[]
): Promise<{ retainedCount: number; restrictedCount: number }> {
  const normalizedRetained = new Set(
    retainedEmails.map((e) => e.trim().toLowerCase()).filter(Boolean)
  );

  const result = await withClient(undefined, async (tx) => {
    const { snapshot } = await getOrgPlanSnapshot(tx, ownerId, true);
    const entitlements = resolveEntitlements(snapshot);
    const seatLimit = entitlements.seatLimit;
    const members = await getOrgActiveNonGuestMembers(tx, ownerId);

    const privilegedEmails = members.filter((m) => m.is_owner || m.is_admin).map((m) => m.email);
    const nonPrivileged = members.filter((m) => !m.is_owner && !m.is_admin);

    const selectedNonPrivileged = nonPrivileged
      .filter((m) => normalizedRetained.has(m.email))
      .map((m) => m.email);

    if (seatLimit !== null && seatLimit !== UNLIMITED) {
      const maxNonPrivileged = Math.max(0, seatLimit - privilegedEmails.length);
      if (selectedNonPrivileged.length > maxNonPrivileged) {
        const err = new Error(
          `You can retain at most ${maxNonPrivileged} non-admin member(s) on your current plan.`
        );
        (err as Error & { statusCode?: number }).statusCode = 400;
        throw err;
      }
    }

    if (seatLimit === null || seatLimit === UNLIMITED || members.length <= seatLimit) {
      return { retainedCount: members.length, restrictedCount: 0 };
    }
    await tx.query(
      "UPDATE organizations SET downgrade_retained_emails = $2::text[] WHERE user_id = $1",
      [ownerId, selectedNonPrivileged]
    );
    const evaluation = await applyPlanDowngrade(ownerId, "member_selection", tx);
    return {
      retainedCount: privilegedEmails.length + selectedNonPrivileged.length,
      restrictedCount: evaluation.restrictedCount,
    };
  });

  await emitOrgEntitlementsUpdated(ownerId, "member_overage_updated");
  return result;
}

/**
 * Restores all read-only members and clears downgrade grace state when an organization upgrades.
 */
export async function restoreOrgMembersOnUpgrade(
  ownerId: string,
  client?: PoolClient
): Promise<void> {
  if (!ownerId) return;

  await withClient(client, async (tx) => {
    await tx.query("SELECT user_id FROM organizations WHERE user_id = $1 FOR UPDATE", [ownerId]);
    await clearDowngradeState(tx, ownerId);
  });

  // A caller that passed its own transaction announces the change after committing it.
  if (!client) await emitOrgEntitlementsUpdated(ownerId, "plan_upgraded");
}

async function clearDowngradeState(tx: PoolClient, ownerId: string): Promise<number> {
  const restored = await tx.query(
    `UPDATE team_members tm
     SET is_read_only = FALSE,
         restricted_by_release = NULL,
         restricted_at = NULL
     FROM teams t
     WHERE tm.team_id = t.id
       AND t.user_id = $1
       AND tm.restricted_by_release = $2`,
    [ownerId, RESTRICTED_BY_RELEASE_TAG]
  );

  await tx.query(
    `UPDATE organizations
     SET downgrade_grace_ends_at = NULL,
         downgrade_reason = NULL,
         downgrade_retained_emails = NULL
     WHERE user_id = $1`,
    [ownerId]
  );

  return restored?.rowCount ?? 0;
}
