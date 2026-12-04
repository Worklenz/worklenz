import {
  buildRecurringInheritedFields,
  canAssignRecurringAssignee,
  coercePgNumber,
  resolveRecurringAssigneeReporter,
  resolveRecurringDurationDays,
  resolveRecurringOccurrenceStartDate,
  resolveRecurringReporterForCreate,
  resolveRecurringStatusId,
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

describe("coercePgNumber", () => {
  it("parses NUMERIC strings returned by node-pg", () => {
    expect(coercePgNumber("120.5")).toBe(120.5);
    expect(coercePgNumber("0")).toBe(0);
  });

  it("passes through finite numbers and nulls invalid values", () => {
    expect(coercePgNumber(8)).toBe(8);
    expect(coercePgNumber(null)).toBeNull();
    expect(coercePgNumber("")).toBeNull();
    expect(coercePgNumber("not-a-number")).toBeNull();
  });
});

describe("resolveRecurringDurationDays", () => {
  it("does not restore template duration when the live task has null duration", () => {
    expect(resolveRecurringDurationDays(null, true, 5)).toBeNull();
  });

  it("preserves duration_days = 0 for same-day occurrences", () => {
    expect(resolveRecurringDurationDays(0, true, 5)).toBe(0);
    expect(resolveRecurringDurationDays("0", true, 5)).toBe(0);
  });

  it("falls back to the template only when there is no live source", () => {
    expect(resolveRecurringDurationDays(undefined, false, 3)).toBe(3);
    expect(resolveRecurringDurationDays(undefined, false, "3")).toBe(3);
  });
});

describe("resolveRecurringOccurrenceStartDate", () => {
  const endDate = {
    clone: () => ({
      subtract: (amount: number) => ({
        format: () => `start-minus-${amount}`,
      }),
    }),
  };

  it("sets start to the due date when duration_days is 0", () => {
    expect(resolveRecurringOccurrenceStartDate(endDate, 0, "YYYY-MM-DD")).toBe(
      "start-minus-0"
    );
  });

  it("subtracts positive durations and skips null", () => {
    expect(resolveRecurringOccurrenceStartDate(endDate, 3, "YYYY-MM-DD")).toBe(
      "start-minus-3"
    );
    expect(
      resolveRecurringOccurrenceStartDate(endDate, null, "YYYY-MM-DD")
    ).toBeNull();
  });
});

describe("resolveRecurringStatusId", () => {
  it("keeps status_id only when it belongs to the occurrence project", () => {
    expect(resolveRecurringStatusId("status-1", true)).toBe("status-1");
  });

  it("drops cross-project status_id mismatches", () => {
    expect(resolveRecurringStatusId("status-old-project", false)).toBeNull();
    expect(resolveRecurringStatusId("status-1", null)).toBeNull();
    expect(resolveRecurringStatusId(null, true)).toBeNull();
  });
});

describe("resolveRecurringReporterForCreate", () => {
  it("passes reporter through when they are a current project member", () => {
    expect(resolveRecurringReporterForCreate("reporter-1", true)).toEqual({
      reporterIdForCreate: "reporter-1",
      reporterIdToRestore: null,
    });
  });

  it("withholds reporter from create_quick_task when membership is missing", () => {
    expect(resolveRecurringReporterForCreate("reporter-1", false)).toEqual({
      reporterIdForCreate: null,
      reporterIdToRestore: "reporter-1",
    });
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
    expect(inherited.duration_days).toBe(2);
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
    // Live start_date null → duration null must not restore template.duration_days
    expect(inherited.duration_days).toBeNull();
  });

  it("preserves same-day duration_days = 0 from the live source", () => {
    const inherited = buildRecurringInheritedFields(
      {
        name: "Same day",
        priority_id: "priority-live",
        project_id: "project-1",
        duration_days: 0,
      },
      baseTemplate
    );

    expect(inherited.duration_days).toBe(0);
  });

  it("accepts NUMERIC string values from pg without falling back incorrectly", () => {
    const inherited = buildRecurringInheritedFields(
      {
        name: "Live name",
        priority_id: "priority-live",
        project_id: "project-1",
        total_minutes: "90",
        weight: "2.5",
        fixed_cost: "15.00",
        duration_days: "4",
      },
      baseTemplate
    );

    expect(inherited.total_minutes).toBe("90");
    expect(inherited.weight).toBe("2.5");
    expect(inherited.fixed_cost).toBe("15.00");
    expect(inherited.duration_days).toBe(4);
  });
});
