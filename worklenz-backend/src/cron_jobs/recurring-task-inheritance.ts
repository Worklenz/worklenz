import {
  IRecurringInheritedTaskFields,
  ITaskTemplate,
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
 * Build the property set a generated occurrence should inherit.
 * Prefers the live original task, falling back to the stored template snapshot.
 */
export function buildRecurringInheritedFields(
  source: Partial<IRecurringInheritedTaskFields> | null | undefined,
  template: ITaskTemplate
): IRecurringInheritedTaskFields {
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
    duration_days:
      source?.duration_days !== undefined && source.duration_days !== null
        ? source.duration_days
        : template.duration_days ?? null,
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
