export interface IRecurringSchedule {
  id: string;
  schedule_type: "daily" | "weekly" | "monthly" | "yearly" | "every_x_days" | "every_x_weeks" | "every_x_months";
  days_of_week: number[] | null;
  day_of_month: number | null;
  date_of_month: number | null;
  week_of_month: number | null;
  interval_days: number | null;
  interval_weeks: number | null;
  interval_months: number | null;
  last_created_task_end_date: Date | null;
  last_checked_at: Date | null;
  last_task_end_date: Date | null;
  created_at: Date;
}

interface ITaskTemplateAssignee {
  team_member_id: string;
  assigned_by?: string | null;
  project_member_id?: string | null;
}

interface ITaskTemplateLabel {
  label_id: string;
}

/** node-pg returns PostgreSQL NUMERIC columns as string | number | null. */
export type PgNumeric = string | number | null;

export interface ITaskTemplate {
  task_id: string;
  schedule_id: string;
  created_at: Date;
  name: string;
  description: string | null;
  priority_id: string;
  project_id: string;
  reporter_id: string | null;
  status_id: string | null;
  assignees: ITaskTemplateAssignee[];
  labels: ITaskTemplateLabel[];
  duration_days: number | string | null;
  phase_id?: string | null;
  total_minutes?: PgNumeric;
  billable?: boolean | null;
  due_time?: string | null;
  issue_type?: string | null;
  epic_id?: string | null;
  story_points?: number | null;
  weight?: PgNumeric;
  fixed_cost?: PgNumeric;
  progress_mode?: string | null;
}

/** Scalar fields copied from the original task onto each generated occurrence. */
export interface IRecurringInheritedTaskFields {
  name: string;
  description: string | null;
  priority_id: string;
  project_id: string;
  reporter_id: string | null;
  phase_id: string | null;
  duration_days: number | string | null;
  total_minutes: PgNumeric;
  billable: boolean | null;
  due_time: string | null;
  issue_type: string | null;
  epic_id: string | null;
  story_points: number | null;
  weight: PgNumeric;
  fixed_cost: PgNumeric;
  progress_mode: string | null;
}
