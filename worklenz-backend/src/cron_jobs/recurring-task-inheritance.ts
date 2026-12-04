import {
  IRecurringInheritedTaskFields,
  ITaskTemplate,
  PgNumeric,
} from "../interfaces/recurring-tasks";

/**
 * Resolve who should be recorded as the assigner when creating assignees on a
 * generated recurring occurrence. Templates historically omitted assigned_by,
 * so fall back to the original reporter when needed.
 */
export function resolveRecurringAssigneeReporter(
  assignedBy: string | null | undefined,
  fallbackReporterId: string | null | undefined
): string | null {
  return assignedBy || fallbackReporterId || null;
}

/**
 * Gate recurring assignee inheritance on current project membership.
 *
 * create_bulk_task_assignees auto-creates a project_members row when the
 * assignee is missing, which would re-add people who were intentionally
 * removed from the project. Only assign when membership is confirmed.
 */
export function canAssignRecurringAssignee(
  isProjectMember: boolean | null | undefined
): boolean {
  return isProjectMember === true;
}

/**
 * Coerce a pg NUMERIC / integer value to a finite number, or null.
 * node-pg often returns NUMERIC columns as strings.
 */
export function coercePgNumber(
  value: PgNumeric | number | string | null | undefined
): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Resolve duration for a generated occurrence.
 *
 * When the live task is present:
 * - Preserve duration_days = 0 (same-day start/end).
 * - Do not fall back to the template when the live task has no start_date
 *   (duration_days is explicitly null).
 * When the live task is absent, fall back to the template snapshot.
 */
export function resolveRecurringDurationDays(
  sourceDurationDays: number | string | null | undefined,
  hasLiveSource: boolean,
  templateDurationDays: number | string | null | undefined
): number | null {
  if (hasLiveSource) {
    // Source row was loaded — treat missing/null duration as intentional
    // (e.g. start_date is null), not as a cue to restore the template.
    if (sourceDurationDays === undefined) {
      return coercePgNumber(templateDurationDays);
    }
    return coercePgNumber(sourceDurationDays);
  }
  return coercePgNumber(templateDurationDays);
}

/**
 * Compute the occurrence start_date from its due date and inherited duration.
 * duration_days = 0 yields the same calendar day (same-day occurrence).
 * null duration leaves start_date unset.
 */
export function resolveRecurringOccurrenceStartDate(
  endDate: { clone: () => { subtract: (amount: number, unit: string) => { format: (fmt: string) => string } } },
  durationDays: number | string | null | undefined,
  dateFormat: string
): string | null {
  const days = coercePgNumber(durationDays);
  if (days === null || days < 0) return null;
  return endDate.clone().subtract(days, "days").format(dateFormat);
}

/**
 * Use template.status_id only when it belongs to the occurrence's project.
 * Cross-project mismatches (task moved after recurring was enabled) must not
 * be passed through — return null so create_quick_task picks the project Todo.
 */
export function resolveRecurringStatusId(
  statusId: string | null | undefined,
  statusBelongsToProject: boolean | null | undefined
): string | null {
  if (!statusId) return null;
  return statusBelongsToProject === true ? statusId : null;
}

/**
 * create_quick_task auto-assigns the reporter and may re-add removed admins via
 * create_task_assignee. Only pass reporter_id into create when they are a
 * current project member; restore attribution afterward if needed.
 */
export function resolveRecurringReporterForCreate(
  reporterId: string | null | undefined,
  isProjectMember: boolean | null | undefined
): { reporterIdForCreate: string | null; reporterIdToRestore: string | null } {
  if (!reporterId) {
    return { reporterIdForCreate: null, reporterIdToRestore: null };
  }
  if (isProjectMember === true) {
    return { reporterIdForCreate: reporterId, reporterIdToRestore: null };
  }
  return { reporterIdForCreate: null, reporterIdToRestore: reporterId };
}

/**
 * Build the property set a generated occurrence should inherit.
 * Prefers the live original task, falling back to the stored template snapshot.
 */
export function buildRecurringInheritedFields(
  source: Partial<IRecurringInheritedTaskFields> | null | undefined,
  template: ITaskTemplate
): IRecurringInheritedTaskFields {
  const hasLiveSource = source != null;

  return {
    name: source?.name || template.name,
    description:
      source?.description !== undefined
        ? source.description
        : template.description ?? null,
    priority_id: source?.priority_id || template.priority_id,
    project_id: source?.project_id || template.project_id,
    reporter_id:
      source?.reporter_id !== undefined
        ? source.reporter_id
        : template.reporter_id ?? null,
    phase_id:
      source?.phase_id !== undefined
        ? source.phase_id ?? null
        : template.phase_id ?? null,
    duration_days: resolveRecurringDurationDays(
      source?.duration_days,
      hasLiveSource,
      template.duration_days
    ),
    total_minutes:
      source?.total_minutes !== undefined
        ? source.total_minutes
        : template.total_minutes ?? null,
    billable:
      source?.billable !== undefined
        ? source.billable
        : template.billable ?? null,
    due_time:
      source?.due_time !== undefined
        ? source.due_time
        : template.due_time ?? null,
    issue_type:
      source?.issue_type !== undefined
        ? source.issue_type
        : template.issue_type ?? null,
    epic_id:
      source?.epic_id !== undefined ? source.epic_id : template.epic_id ?? null,
    story_points:
      source?.story_points !== undefined
        ? source.story_points
        : template.story_points ?? null,
    weight:
      source?.weight !== undefined ? source.weight : template.weight ?? null,
    fixed_cost:
      source?.fixed_cost !== undefined
        ? source.fixed_cost
        : template.fixed_cost ?? null,
    progress_mode:
      source?.progress_mode !== undefined
        ? source.progress_mode
        : template.progress_mode ?? null,
  };
}
