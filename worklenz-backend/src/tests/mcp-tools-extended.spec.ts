process.env.FRONTEND_URL = "app.example.com";

jest.mock("../shared/utils", () => ({
  log_error: jest.fn(),
  isLocalServer: () => false,
  htmlToPlainText: (s: string | null) => (s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
}));

import { createProject } from "../mcp/tools/create-project";
import { createTask } from "../mcp/tools/create-task";
import { updateTask } from "../mcp/tools/update-task";
import { deleteTask } from "../mcp/tools/delete-task";
import { listPhases } from "../mcp/tools/list-phases";
import { createPhase } from "../mcp/tools/create-phase";
import { updatePhase } from "../mcp/tools/update-phase";
import { deletePhase } from "../mcp/tools/delete-phase";
import { manageSprint } from "../mcp/tools/manage-sprint";
import { listProjectMembers } from "../mcp/tools/list-project-members";
import { getMyNotifications } from "../mcp/tools/get-my-notifications";
import { getMyTodos } from "../mcp/tools/get-my-todos";
import { manageTodo } from "../mcp/tools/manage-todo";
import { getProject } from "../mcp/tools/get-project";
import { getProjectBudget } from "../mcp/tools/get-project-budget";
import { PlanRequiredError } from "../mcp/tools/runner";
import { ApiError } from "../mcp/api-client";
import { IToolContext, ToolInputError } from "../mcp/tools/types";
import { IMcpAuth } from "../mcp/types";

const P1 = "00000000-0000-0000-0000-000000000001";
const PH1 = "00000000-0000-0000-0000-000000000010";
const PH_OTHER = "00000000-0000-0000-0000-000000000099";
const T1 = "00000000-0000-0000-0000-000000000020";
const M1 = "00000000-0000-0000-0000-000000000030";
const S1 = "00000000-0000-0000-0000-000000000040";
const PRIO_HIGH = "00000000-0000-0000-0000-000000000050";

const auth: IMcpAuth = {
  connectionId: "c-1",
  userId: "u-1",
  teamId: "t-1",
  organizationId: "o-1",
  scopes: ["read", "write"],
  clientName: "Claude",
};

const makeCtx = () => {
  const api = {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
  };
  return { api, ctx: { auth, api } as unknown as IToolContext };
};

describe("create_task with phases, dates, and assignees", () => {
  it("validates phase_id and assignee_ids belong to the project and maps dates to start/end", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/statuses") return [{ id: S1, name: "To Do", category_name: "Todo", is_done: false }];
      if (path === "/api/v1/task-priorities") return [{ id: PRIO_HIGH, name: "High" }];
      if (path === "/api/v1/task-phases") return [{ id: PH1, name: "Sprint 1" }];
      if (path === `/api/v1/project-members/${P1}`) return [{ id: M1, team_member_id: "tm-1", name: "Alex" }];
      return [];
    });
    api.post.mockResolvedValue({ task: { id: T1, name: "Build API", task_key: "WLZ-1" }, assignees: [] });

    const outcome = await createTask.run(ctx, {
      project_id: P1,
      name: "Build API",
      priority: "high",
      phase_id: PH1,
      start_date: "2026-12-01",
      end_date: "2026-12-05",
      assignee_ids: [M1],
    } as never);

    expect(api.post).toHaveBeenCalledWith(
      "/api/v1/tasks",
      expect.objectContaining({
        project_id: P1,
        name: "Build API",
        priority_id: PRIO_HIGH,
        phase_id: PH1,
        start: "2026-12-01T00:00:00.000Z",
        end: "2026-12-05T23:59:59.000Z",
        assignees: [M1],
      })
    );
    expect(outcome.data).toMatchObject({ id: T1, phase_id: PH1 });
  });

  it("blocks cross-project phase_id and non-project assignee_ids", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/statuses") return [{ id: S1, name: "To Do", category_name: "Todo", is_done: false }];
      if (path === "/api/v1/task-phases") return [{ id: PH1, name: "Sprint 1" }];
      if (path === `/api/v1/project-members/${P1}`) return [{ id: M1, team_member_id: "tm-1", name: "Alex" }];
      return [];
    });

    await expect(
      createTask.run(ctx, { project_id: P1, name: "Bad phase", phase_id: PH_OTHER } as never)
    ).rejects.toBeInstanceOf(ToolInputError);

    await expect(
      createTask.run(ctx, { project_id: P1, name: "Bad member", assignee_ids: [PH_OTHER] } as never)
    ).rejects.toBeInstanceOf(ToolInputError);

    api.get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/statuses") return [{ id: S1, name: "To Do", category_name: "Todo", is_done: false }];
      if (path === "/api/v1/tasks/info") return { task: { id: T1, project_id: PH_OTHER } };
      return [];
    });

    await expect(
      createTask.run(ctx, { project_id: P1, name: "Cross-project subtask", parent_task_id: T1 } as never)
    ).rejects.toThrow(/parent_task_id/);

    expect(api.post).not.toHaveBeenCalled();
  });

  it("defaults to the first to-do status, although in-progress statuses are listed first", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockResolvedValue([
      { id: PH_OTHER, name: "In Progress", category_name: "Doing", is_done: false },
      { id: S1, name: "Backlog", category_name: "To do", is_done: false },
      { id: PH1, name: "Done", category_name: "Done", is_done: true },
    ]);
    api.post.mockResolvedValue({ task: { id: T1, name: "New" }, assignees: [] });

    const outcome = await createTask.run(ctx, { project_id: P1, name: "New" } as never);

    expect(api.post).toHaveBeenCalledWith("/api/v1/tasks", expect.objectContaining({ status_id: S1 }));
    expect(outcome).toMatchObject({ data: { id: T1, status: "Backlog" }, targetIds: [T1] });
  });

  it("rejects end_date earlier than start_date", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockResolvedValue([{ id: S1, name: "To Do", category_name: "Todo", is_done: false }]);

    await expect(
      createTask.run(ctx, {
        project_id: P1,
        name: "Bad dates",
        start_date: "2026-12-10",
        end_date: "2026-12-01",
      } as never)
    ).rejects.toThrow(/end_date/);
  });
});

describe("update_task", () => {
  it("keeps the stored dates under the keys update_task reads, and guards against stale writes", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockResolvedValue({
      task: {
        id: T1, name: "Task", description: null, project_id: P1, status_id: S1, priority_id: PRIO_HIGH,
        start_date: "2026-12-01T00:00:00.000Z", end_date: "2026-12-05T23:59:59.000Z",
        updated_at: "2026-12-02T10:00:00.123456+00:00", total_minutes: 0, assignees: [],
      },
    });
    api.put.mockResolvedValue({});

    await updateTask.run(ctx, { task_id: T1, project_id: P1, name: "Renamed" } as never);

    expect(api.put).toHaveBeenCalledWith(`/api/v1/tasks/${T1}?inline=true`, expect.objectContaining({
      start: "2026-12-01T00:00:00.000Z",
      end: "2026-12-05T23:59:59.000Z",
      expected_updated_at: "2026-12-02T10:00:00.123456+00:00",
      expected_assignees: [],
    }));
  });

  it("updates task fields and moves phase/sprint cleanly", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/task-phases") return [{ id: PH1, name: "Phase 1" }];
      if (path === "/api/v1/tasks/info") {
        return {
          task: {
            id: T1,
            name: "Old Name",
            description: "Old desc",
            project_id: P1,
            status_id: S1,
            priority_id: PRIO_HIGH,
            start_date: null,
            end_date: null,
            total_minutes: 60,
            assignees: [M1],
          },
        };
      }
      return [];
    });
    api.put.mockResolvedValue({});

    const outcome = await updateTask.run(ctx, {
      task_id: T1,
      project_id: P1,
      name: "New Name",
      phase_id: PH1,
    } as never);

    expect(api.put).toHaveBeenCalledWith(
      `/api/v1/tasks/${T1}?inline=true`,
      expect.objectContaining({ id: T1, project_id: P1, name: "New Name", priority_id: PRIO_HIGH, status_id: S1 })
    );
    expect(api.put).toHaveBeenCalledWith(`/api/v1/tasks/${T1}/group`, {
      project_id: P1,
      group_type: "phase",
      group_value: PH1,
    });
    expect(outcome.data).toMatchObject({ task_id: T1, updated: true, phase_id: PH1 });
  });

  it("blocks phase updates when task_id belongs to a different project", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockResolvedValue({ task: { id: T1, project_id: PH_OTHER } });

    await expect(
      updateTask.run(ctx, { task_id: T1, project_id: P1, phase_id: PH1 } as never)
    ).rejects.toThrow(/not found in the specified project/);
    expect(api.put).not.toHaveBeenCalled();
  });
});

describe("phases and sprints tools", () => {
  it("lists phases, creates a sprint/phase, and prevents cross-project sprint transitions", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockResolvedValue([
      { id: PH1, name: "Sprint 1", sprint_status: "planned", usage: 3, sprint_goal: "Ship MCP" },
    ]);

    const listed = await listPhases.run(ctx, { project_id: P1 } as never);
    expect(listed.data).toMatchObject({
      project_id: P1,
      phases: [{ id: PH1, name: "Sprint 1", sprint_status: "planned", task_count: 3, sprint_goal: "Ship MCP" }],
    });

    api.post.mockResolvedValue({ id: PH1, name: "Sprint 2", sprint_status: "planned" });
    const created = await createPhase.run(ctx, { project_id: P1, name: "Sprint 2" } as never);
    expect(api.post).toHaveBeenCalledWith(`/api/v1/task-phases?id=${P1}`, { name: "Sprint 2" });
    expect(created.data).toMatchObject({ id: PH1, name: "Sprint 2" });

    await expect(
      manageSprint.run(ctx, { project_id: P1, phase_id: PH_OTHER, action: "start" } as never)
    ).rejects.toBeInstanceOf(ToolInputError);
  });
});

describe("members, notifications, and todos", () => {
  it("omits raw email PII in list_project_members and strips HTML in notifications", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockResolvedValueOnce([
      { id: M1, team_member_id: "tm-1", user_id: "u-1", name: "Alex", email: "secret@acme.org", job_title: "PM" },
    ]);

    const members = await listProjectMembers.run(ctx, { project_id: P1 } as never);
    expect(JSON.stringify(members.data)).not.toContain("secret@acme.org");
    expect(members.data).toMatchObject({
      members: [{ project_member_id: M1, name: "Alex", job_title: "PM" }],
    });

    api.get
      .mockResolvedValueOnce([{ id: "n-1", message: "<b>Alex</b> mentioned you", read: false }])
      .mockResolvedValueOnce(140);
    const notifs = await getMyNotifications.run(ctx, {} as never);
    expect(notifs.data).toMatchObject({
      notifications: [{ id: "n-1", message: "Alex mentioned you", read: false }],
      returned: 1,
      total: 140,
      total_is_minimum: false,
      scope: "current_workspace",
    });
    expect(api.get).toHaveBeenCalledWith("/api/v1/notifications/unread-count");
  });

  it("validates manage_todo inputs", async () => {
    const { api, ctx } = makeCtx();
    await expect(manageTodo.run(ctx, { action: "create" } as never)).rejects.toBeInstanceOf(ToolInputError);
    api.post.mockResolvedValue({});
    const res = await manageTodo.run(ctx, { action: "create", name: "Review PR" } as never);
    expect(res.data).toEqual({ created: true, name: "Review PR" });
  });

  it("matches Worklenz todo list count by defaulting to current week and including completed items", async () => {
    const { api, ctx } = makeCtx();
    const now = new Date();
    const inThisWeek = now.toISOString();
    const oldDate = new Date(now.getTime() - 21 * 24 * 60 * 60 * 1000).toISOString();

    api.get.mockResolvedValueOnce([
      { id: "td-1", name: "Created this week", done: false, created_at: inThisWeek, updated_at: inThisWeek },
      { id: "td-2", name: "Completed this week", done: true, created_at: oldDate, updated_at: inThisWeek },
      { id: "td-3", name: "Old open item", done: false, created_at: oldDate, updated_at: oldDate },
    ]);

    const weekly = await getMyTodos.run(ctx, {} as never);
    expect(api.get).toHaveBeenCalledWith("/api/v1/todo-list", {
      showCompleted: "true",
      search: undefined,
    });
    expect(weekly.data).toMatchObject({
      returned: 2,
      total: 2,
      open_count: 1,
      completed_count: 1,
      period: "week",
    });

    api.get.mockResolvedValueOnce([
      { id: "td-1", name: "Created this week", done: false, created_at: inThisWeek, updated_at: inThisWeek },
      { id: "td-3", name: "Old open item", done: false, created_at: oldDate, updated_at: oldDate },
    ]);

    const allOpen = await getMyTodos.run(ctx, { period: "all", include_completed: false, limit: 1 } as never);
    expect(api.get).toHaveBeenLastCalledWith("/api/v1/todo-list", {
      showCompleted: undefined,
      search: undefined,
    });
    expect(allOpen.data).toMatchObject({
      returned: 1,
      total: 2,
      open_count: 2,
      completed_count: 0,
      period: "all",
    });
  });
});

describe("create_project, update_phase, delete_task, delete_phase, and markdown descriptions", () => {
  it("creates a software project with resolved status_id", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockResolvedValue([{ id: S1, name: "In Progress" }]);
    api.post.mockResolvedValue({ id: P1, name: "FeedbackPulse", key: "FP", project_type: "software" });

    const res = await createProject.run(ctx, { name: "FeedbackPulse", project_type: "software" } as never);
    expect(api.post).toHaveBeenCalledWith(
      "/api/v1/projects",
      expect.objectContaining({ name: "FeedbackPulse", status_id: S1, project_type: "software", color_code: "#1890ff" })
    );
    expect(res.data).toMatchObject({ id: P1, key: "FP", project_type: "software", status: "In Progress" });
  });

  it("updates a phase/sprint and verifies project ownership", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockResolvedValue([{ id: PH1, name: "Sprint 1", start_date: null, end_date: null, sprint_goal: null }]);
    api.put.mockResolvedValue({ id: PH1, name: "Sprint 1 - Core" });

    const res = await updatePhase.run(ctx, {
      project_id: P1,
      phase_id: PH1,
      name: "Sprint 1 - Core",
      end_date: "2026-12-10",
    } as never);
    expect(api.put).toHaveBeenCalledWith(
      `/api/v1/task-phases/${PH1}?id=${P1}`,
      expect.objectContaining({ name: "Sprint 1 - Core", end_date: "2026-12-10T23:59:59.000Z" })
    );
    expect(res.data).toMatchObject({ id: PH1, name: "Sprint 1 - Core" });
  });

  it("verifies project ownership before deleting a task or phase", async () => {
    const api = { get: jest.fn(), post: jest.fn(), put: jest.fn(), del: jest.fn().mockResolvedValue({}) };
    const ctx = { auth, api } as unknown as IToolContext;

    api.get.mockResolvedValueOnce({ task: { id: T1, project_id: PH_OTHER, name: "Wrong" } });
    await expect(deleteTask.run(ctx, { task_id: T1, project_id: P1 } as never)).rejects.toThrow(/not found/);
    expect(api.del).not.toHaveBeenCalled();

    api.get.mockResolvedValueOnce({ task: { id: T1, project_id: P1, name: "Marker" } });
    const delTask = await deleteTask.run(ctx, { task_id: T1, project_id: P1 } as never);
    expect(api.del).toHaveBeenCalledWith(`/api/v1/tasks/${T1}`);
    expect(delTask.data).toMatchObject({ deleted: true, task_id: T1 });

    api.get.mockResolvedValueOnce([{ id: PH1, name: "Sprint 1" }]);
    const delPhase = await deletePhase.run(ctx, { project_id: P1, phase_id: PH1 } as never);
    expect(api.del).toHaveBeenCalledWith(`/api/v1/task-phases/${PH1}?id=${P1}`);
    expect(delPhase.data).toMatchObject({ deleted: true, phase_id: PH1 });
  });

  it("converts markdown descriptions to HTML and returns status name on create_task", async () => {
    const { api, ctx } = makeCtx();
    api.get.mockResolvedValue([{ id: S1, name: "To Do", category_name: "Todo", is_done: false }]);
    api.post.mockResolvedValue({ task: { id: T1, name: "Spec Task" }, assignees: [] });

    const res = await createTask.run(ctx, {
      project_id: P1,
      name: "Spec Task",
      description: "**Bold** item",
    } as never);
    expect(api.post).toHaveBeenCalledWith(
      "/api/v1/tasks",
      expect.objectContaining({ description: expect.stringContaining("<strong>Bold</strong>") })
    );
    expect(res.data).toMatchObject({ id: T1, status: "To Do", status_id: S1 });
  });
});

describe("budget and plan_required gating on get_project and get_project_budget", () => {
  const projectDetail = {
    id: P1,
    name: "Acme",
    key: "ACM",
    status: "Active",
    client_name: null,
    project_owner: "Sam",
    category_name: null,
    start_date: null,
    end_date: null,
    budget: 50000,
    currency: "USD",
    notes: null,
    man_days: 10,
    working_days: 10,
    hours_per_day: 8,
  };

  it("omits budget and currency from get_project for Free and Pro tiers, includes them for Business", async () => {
    for (const planTier of ["free", "pro"] as const) {
      const api = {
        get: jest.fn(async (path: string) =>
          path.includes("/overview/") ? { done_task_count: "1", pending_task_count: "2" } : projectDetail
        ),
      };
      const outcome = await getProject.run({ auth: { ...auth, planTier }, api } as unknown as IToolContext, { project_id: P1 });
      expect(outcome.data).not.toHaveProperty("budget");
      expect(outcome.data).not.toHaveProperty("currency");
    }

    const api = {
      get: jest.fn(async (path: string) =>
        path.includes("/overview/") ? { done_task_count: "1", pending_task_count: "2" } : projectDetail
      ),
    };
    const outcome = await getProject.run({ auth: { ...auth, planTier: "business" }, api } as unknown as IToolContext, { project_id: P1 });
    expect(outcome.data).toMatchObject({ budget: 50000, currency: "USD" });
  });

  it("throws PlanRequiredError from get_project_budget for Free/Pro tiers without calling the API", async () => {
    for (const planTier of ["free", "pro"] as const) {
      const api = { get: jest.fn() };
      await expect(
        getProjectBudget.run({ auth: { ...auth, planTier }, api } as unknown as IToolContext, { project_id: P1 })
      ).rejects.toBeInstanceOf(PlanRequiredError);
      expect(api.get).not.toHaveBeenCalled();
    }
  });

  it("surfaces plan_required 403 from finance API while still falling back on permission 403", async () => {
    const planDeniedApi = {
      get: jest.fn(async (path: string) => {
        if (path.includes("project-finance")) throw new ApiError(403, "This feature requires a Business plan");
        return projectDetail;
      }),
    };
    await expect(
      getProjectBudget.run({ auth: { ...auth, planTier: "business" }, api: planDeniedApi } as unknown as IToolContext, { project_id: P1 })
    ).rejects.toBeInstanceOf(PlanRequiredError);

    const roleDeniedApi = {
      get: jest.fn(async (path: string) => {
        if (path.includes("project-finance")) throw new ApiError(403, "You do not have finance access.");
        return projectDetail;
      }),
    };
    const fallback = await getProjectBudget.run({ auth: { ...auth, planTier: "business" }, api: roleDeniedApi } as unknown as IToolContext, { project_id: P1 });
    expect(fallback.data).toMatchObject({
      project_id: P1,
      budget: 50000,
      finance_note: expect.any(String),
    });
  });
});
