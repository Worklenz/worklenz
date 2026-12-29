/**
 * S12: the one definition of "approved time" for reports (FR 3.2.21).
 *
 * A time log counts when its owner had no timesheet to get approved for that week, or the week's
 * timesheet is approved:
 *  - exempt members and guests, by their current status;
 *  - weeks that ended before approvals were enabled, or before the person joined the organization;
 *  - an approved week.
 * Anything else does not count. Inside the back window (and after it, up to future weeks) it is
 * "pending"; older than the window it is excluded.
 *
 * SQL text only: no database access. Whether the filter applies, and each person's cut-off instants,
 * come from services/timesheets/approved-time.service.ts.
 */

export const APPROVED_ONLY_LABEL = "Approved time only";

export interface ApprovedTimeScope {
  organizationId: string;
  /** Exempt members and guests: all their time counts. */
  alwaysCounted: string[];
  /** People of the organization, with their cut-offs at the same position in the two arrays below. */
  userIds: string[];
  /** Start of the person's first week that needs a timesheet, in their timezone. */
  countedBefore: string[];
  /** Start of the earliest week of the person's back window, in their timezone. */
  pendingFrom: string[];
  /** The cut-offs for someone no longer in any team, in the default timezone. */
  otherCountedBefore: string;
  otherPendingFrom: string;
}

export type ApprovedTimeMode = "counted" | "pending";

export interface ApprovedTimeFilter {
  scope: ApprovedTimeScope;
  mode: ApprovedTimeMode;
}

/**
 * A boolean SQL expression over one time log. `userColumn` and `atColumn` must be qualified with the
 * log's table or alias: unqualified names would bind to the timesheets table inside the subqueries.
 * `add` appends a parameter and returns its placeholder.
 */
export function approvedTimeCondition(
  filter: ApprovedTimeFilter,
  add: (value: unknown) => string,
  userColumn: string,
  atColumn: string
): string {
  const { scope, mode } = filter;
  const organization = add(scope.organizationId);
  const exempt = add(scope.alwaysCounted);
  const users = add(scope.userIds);
  const cutoffOf = (values: string[], fallback: string) =>
    `COALESCE((SELECT f.cutoff FROM unnest(${users}::uuid[], ${add(values)}::timestamptz[]) AS f(member_id, cutoff)`
    + ` WHERE f.member_id = ${userColumn}), ${add(fallback)}::timestamptz)`;
  const inWeek = (alias: string) =>
    `${alias}.user_id = ${userColumn} AND ${alias}.organization_id = ${organization}::uuid`
    + ` AND ${atColumn} >= ${alias}.period_start AND ${atColumn} < ${alias}.period_end`;

  // The approved branch is served by the partial index idx_timesheets_approved_period.
  const counted =
    `(EXISTS (SELECT 1 FROM timesheets ats WHERE ats.status = 'approved' AND ${inWeek("ats")})`
    + ` OR ${userColumn} = ANY(${exempt}::uuid[])`
    // Someone who rejoined keeps their history: a week they did submit still needs approval.
    + ` OR (${atColumn} < ${cutoffOf(scope.countedBefore, scope.otherCountedBefore)}`
    + ` AND NOT EXISTS (SELECT 1 FROM timesheets sts WHERE sts.status IN ('submitted', 'rejected') AND ${inWeek("sts")})))`;

  if (mode === "counted") return counted;
  return `(NOT ${counted} AND ${atColumn} >= ${cutoffOf(scope.pendingFrom, scope.otherPendingFrom)})`;
}

/**
 * For queries that build their parameters as an array: appends this filter's parameters to `params`.
 * Returns "" when there is no filter, so the query text is unchanged.
 */
export function approvedTimeSql(
  filter: ApprovedTimeFilter | null | undefined,
  params: unknown[],
  userColumn: string,
  atColumn: string,
  prefix = " AND "
): string {
  if (!filter) return "";
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  return `${prefix}${approvedTimeCondition(filter, add, userColumn, atColumn)}`;
}
