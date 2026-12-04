import {
  buildRecurringInheritedFields,
  canAssignRecurringAssignee,
  resolveRecurringAssigneeReporter,
} from "../cron_jobs/recurring-task-inheritance";
import { ITaskTemplate } from "../interfaces/recurring-tasks";

const baseTemplate: ITaskTemplate = {
  task_id: "task-1",
  schedule_id: "schedule-1",
  created_at: new Date("2026-01-01T00:00:00.000Z"),
  name: "Template name",
  description: "Template description",
  priority_id: "priority-template",
  project_id: "project-1",
  reporter_id: "reporter-template",
  status_id: "status-todo",
  assignees: [{ team_member_id: "member-1" }],
  labels: [{ label_id: "label-1" }],
  duration_days: 2,
  phase_id: "phase-template",
  total_minutes: 30,
  billable: false,
  due_time: "09:00:00",
  issue_type: "task",
  epic_id: "epic-template",
  story_points: 1,
  weight: 1,
  fixed_cost: 10,
  progress_mode: "manual",
};

describe("resolveRecurringAssigneeReporter", () => {
  it("prefers assigned_by when present", () => {
    expect(
      resolveRecurringAssigneeReporter("assigner-1", "reporter-1")
    ).toBe("assigner-1");
  });

  it("falls back to reporter when assigned_by is missing", () => {
    expect(resolveRecurringAssigneeReporter(null, "reporter-1")).toBe(
      "reporter-1"
    );
    expect(resolveRecurringAssigneeReporter(undefined, "reporter-1")).toBe(
      "reporter-1"
    );
  });

  it("returns null when neither assigner nor reporter is available", () => {
    expect(resolveRecurringAssigneeReporter(null, null)).toBeNull();
  });
});

describe("canAssignRecurringAssignee", () => {
  it("allows assignment only for confirmed project members", () => {
    expect(canAssignRecurringAssignee(true)).toBe(true);
  });

  it("blocks assignment when the member is not on the project", () => {
    expect(canAssignRecurringAssignee(false)).toBe(false);
    expect(canAssignRecurringAssignee(null)).toBe(false);
    expect(canAssignRecurringAssignee(undefined)).toBe(false);
  });
});

describe("buildRecurringInheritedFields", () => {
  it("prefers live original-task values over the template snapshot", () => {
    const inherited = buildRecurringInheritedFields(
      {
        name: "Live name",
        description: "Live description",
        priority_id: "priority-live",
        project_id: "project-1",
        reporter_id: "reporter-live",
        phase_id: "phase-live",
        duration_days: 5,
        total_minutes: 120,
        billable: true,
        due_time: "17:30:00",
        issue_type: "bug",
        epic_id: "epic-live",
        story_points: 8,
        weight: 3,
        fixed_cost: 25,
        progress_mode: "weighted",
      },
      baseTemplate
    );

    expect(inherited).toEqual({
      name: "Live name",
      description: "Live description",
      priority_id: "priority-live",
      project_id: "project-1",
      reporter_id: "reporter-live",
      phase_id: "phase-live",
      duration_days: 5,
      total_minutes: 120,
      billable: true,
      due_time: "17:30:00",
      issue_type: "bug",
      epic_id: "epic-live",
      story_points: 8,
      weight: 3,
      fixed_cost: 25,
      progress_mode: "weighted",
    });
  });

  it("falls back to template values when the live source is unavailable", () => {
    const inherited = buildRecurringInheritedFields(null, baseTemplate);

    expect(inherited.name).toBe("Template name");
    expect(inherited.description).toBe("Template description");
    expect(inherited.priority_id).toBe("priority-template");
    expect(inherited.phase_id).toBe("phase-template");
    expect(inherited.total_minutes).toBe(30);
    expect(inherited.billable).toBe(false);
    expect(inherited.due_time).toBe("09:00:00");
    expect(inherited.issue_type).toBe("task");
    expect(inherited.epic_id).toBe("epic-template");
    expect(inherited.story_points).toBe(1);
  });

  it("preserves explicit nulls from the live source for optional fields", () => {
    const inherited = buildRecurringInheritedFields(
      {
        name: "Live name",
        description: null,
        priority_id: "priority-live",
        project_id: "project-1",
        reporter_id: null,
        phase_id: null,
        duration_days: null,
        total_minutes: 0,
        billable: true,
        due_time: null,
        issue_type: "story",
        epic_id: null,
        story_points: null,
        weight: null,
        fixed_cost: null,
        progress_mode: null,
      },
      baseTemplate
    );

    expect(inherited.description).toBeNull();
    expect(inherited.reporter_id).toBeNull();
    expect(inherited.phase_id).toBeNull();
    expect(inherited.epic_id).toBeNull();
    expect(inherited.story_points).toBeNull();
    expect(inherited.due_time).toBeNull();
  });
});
