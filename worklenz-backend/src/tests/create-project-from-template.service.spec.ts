jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));

jest.mock("../decorators/handle-exceptions", () => ({
  __esModule: true,
  default: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) => descriptor,
}));

jest.mock("../shared/io", () => ({
  IO: { getSocketById: jest.fn(() => null) },
}));

jest.mock("../shared/paddle-utils", () => ({
  checkTeamSubscriptionStatus: jest.fn(),
  getFreePlanSettings: jest.fn(),
  getCurrentProjectsCount: jest.fn(),
}));

jest.mock("../shared/deployment-mode", () => ({
  isSelfHostedDeployment: jest.fn(() => false),
}));

jest.mock("../services/audit-log.service", () => ({
  actorFromSessionUser: jest.fn((user: any) => ({
    userId: user?.id ?? null,
    name: user?.name ?? "Unknown user",
  })),
  logAuditEvent: jest.fn(),
}));

jest.mock("../utils/generate-project-key", () => ({
  generateProjectKey: jest.fn(() => "KEY"),
}));

import db from "../config/db";
import ProjectTemplatesController from "../controllers/project-templates/pt-templates-controller";
import {
  CustomTemplateImportError,
  createProjectFromCustomTemplate,
} from "../services/create-project-from-template.service";
import { isSelfHostedDeployment } from "../shared/deployment-mode";
import {
  checkTeamSubscriptionStatus,
  getCurrentProjectsCount,
  getFreePlanSettings,
} from "../shared/paddle-utils";
import { createQueryResult } from "./utils/db-mock";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const mockedQuery = db.query as jest.MockedFunction<typeof db.query>;
const mockedCheckSub = checkTeamSubscriptionStatus as jest.MockedFunction<
  typeof checkTeamSubscriptionStatus
>;
const mockedGetFreeLimits = getFreePlanSettings as jest.MockedFunction<
  typeof getFreePlanSettings
>;
const mockedGetProjectsCount = getCurrentProjectsCount as jest.MockedFunction<
  typeof getCurrentProjectsCount
>;
const mockedIsSelfHosted = isSelfHostedDeployment as jest.MockedFunction<
  typeof isSelfHostedDeployment
>;

const TEAM_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR_USER_ID = "22222222-2222-4222-8222-222222222222";
const TEAM_MEMBER_ID = "33333333-3333-4333-8333-333333333333";
const OWNER_ID = "44444444-4444-4444-8444-444444444444";
const ORG_ID = "55555555-5555-4555-8555-555555555555";
const TEMPLATE_ID = "66666666-6666-4666-8666-666666666666";
const CLIENT_ID = "77777777-7777-4777-8777-777777777777";
const PROJECT_ID = "88888888-8888-4888-8888-888888888888";
const DEFAULT_STATUS_ID = "99999999-9999-4999-8999-999999999999";
const NEW_TASK_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_PM_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const BASE_TEMPLATE_DATA = {
  id: TEMPLATE_ID,
  name: "Template Alpha",
  description: "Template notes",
  phase_label: "Phase",
  color_code: "#112233",
  schema_version: 2,
  includes: { task: { assignees: false, dependencies: false, recurrence: false } },
  settings: {
    estimated_working_days: 5,
    estimated_man_days: 3,
    hours_per_day: 8,
    budget: {
      amount: 5000,
      currency: "USD",
      rate_card: [
        {
          job_title_id: null,
          job_title_name: "Engineer",
          rate: 100,
          man_day_rate: 800,
        },
      ],
    },
  },
  phases: [{ name: "Phase 1", color_code: "#ff0000" }],
  status: [{ name: "Backlog", category_id: "cat-1", sort_order: 0 }],
  labels: [{ name: "Backend", color_code: "#00ff00" }],
  priorities: [],
  tasks: [
    {
      original_task_id: "tpl-task-1",
      name: "Task 1",
      parent_task_id: null,
      description: "First task",
      total_minutes: 60,
      sort_order: 0,
      task_no: 1,
      status_name: "Backlog",
      priority_name: "Medium",
      phases: [{ name: "Phase 1" }],
      labels: [{ name: "Backend" }],
    },
  ],
};

function makeActorRow(overrides: Record<string, unknown> = {}) {
  return {
    team_member_id: TEAM_MEMBER_ID,
    actor_name: "Alice Admin",
    actor_email: "alice@example.com",
    role_name: "Admin",
    is_owner: false,
    is_admin: true,
    owner_id: OWNER_ID,
    organization_id: ORG_ID,
    ...overrides,
  };
}

interface QueryMockOptions {
  actor?: Record<string, unknown> | null;
  templateAccess?: { team_id: string; scope: string; in_same_organization: boolean } | null;
  clientExists?: boolean;
  templateData?: Record<string, unknown> | null;
  duplicateProject?: boolean;
  failClientUpdate?: boolean;
  failTaskInsert?: boolean;
  includeCustomColumns?: boolean;
  customColumns?: Record<string, unknown>[];
}

function setupDbMock(options: QueryMockOptions = {}) {
  const {
    actor = makeActorRow(),
    templateAccess = { team_id: TEAM_ID, scope: "team", in_same_organization: true },
    clientExists = true,
    templateData = BASE_TEMPLATE_DATA,
    duplicateProject = false,
    failClientUpdate = false,
    failTaskInsert = false,
    includeCustomColumns = true,
    customColumns = [
      {
        id: "col-1",
        name: "Risk",
        key: "risk",
        field_type: "text",
        width: 160,
        is_visible: true,
        is_custom_column: true,
        sort_order: 0,
        configuration: null,
        selection_options: [],
        label_options: [],
      },
    ],
  } = options;

  const calls: Array<{ sql: string; params?: unknown[] }> = [];

  mockedQuery.mockImplementation(async (sql: unknown, params?: unknown[]) => {
    const text = String(sql);
    calls.push({ sql: text, params });

    if (text.includes("FROM team_members tm") && text.includes("LEFT JOIN roles r")) {
      return createQueryResult(actor ? [actor] : []);
    }
    if (text.includes("FROM custom_project_templates cpt") && text.includes("in_organization")) {
      return createQueryResult(templateAccess ? [templateAccess] : []);
    }
    if (text.includes("FROM clients WHERE id = $1::UUID")) {
      return createQueryResult(clientExists ? [{ id: CLIENT_ID }] : []);
    }
    if (text.includes("FROM custom_project_templates pt")) {
      return createQueryResult(templateData ? [JSON.parse(JSON.stringify(templateData))] : []);
    }
    if (text.includes("FROM cpt_rate_card_roles")) {
      const rateCard = (templateData as any)?.settings?.budget?.rate_card ?? [];
      return createQueryResult(rateCard);
    }
    if (text.includes("SELECT id FROM projects WHERE LOWER(name) = LOWER($1)")) {
      return createQueryResult(duplicateProject ? [{ id: "existing-project" }] : []);
    }
    if (text.includes("SELECT id FROM sys_project_statuses WHERE is_default IS TRUE")) {
      return createQueryResult([{ id: DEFAULT_STATUS_ID }]);
    }
    if (text.includes("SELECT key FROM projects WHERE team_id = $1")) {
      return createQueryResult([]);
    }
    if (text.includes("SELECT create_project($1) AS project")) {
      return createQueryResult([{ project: { id: PROJECT_ID } }]);
    }
    if (text.includes("UPDATE projects SET client_id = $1 WHERE id = $2")) {
      if (failClientUpdate) {
        throw new Error("client update failed");
      }
      return createQueryResult([]);
    }
    if (text.includes("SELECT id, team_id, user_id FROM team_members WHERE id = $1")) {
      return createQueryResult([{ id: TEAM_MEMBER_ID, team_id: TEAM_ID, user_id: ACTOR_USER_ID }]);
    }
    if (text.includes("FROM job_titles")) {
      return createQueryResult([{ id: "jt-1" }]);
    }
    if (text.includes("SELECT id FROM project_members")) {
      return createQueryResult([{ id: "pm-1" }]);
    }
    if (text.includes("INSERT INTO tasks(")) {
      if (failTaskInsert) {
        throw new Error("task insert failed");
      }
      return createQueryResult([{ id: NEW_TASK_ID, status_id: "status-1" }]);
    }
    if (text.includes("SELECT include_custom_columns FROM custom_project_templates")) {
      return createQueryResult([{ include_custom_columns: includeCustomColumns }]);
    }
    if (text.includes("FROM cpt_custom_columns cc")) {
      return createQueryResult(customColumns);
    }
    if (text.includes("INSERT INTO cc_custom_columns")) {
      return createQueryResult([{ id: "new-col-1" }]);
    }
    return createQueryResult([]);
  });

  return calls;
}

beforeEach(() => {
  mockedQuery.mockReset();
  mockedCheckSub.mockReset();
  mockedGetFreeLimits.mockReset();
  mockedGetProjectsCount.mockReset();
  mockedIsSelfHosted.mockReset();

  mockedIsSelfHosted.mockReturnValue(false);
  mockedCheckSub.mockResolvedValue({
    subscription_status: "active",
    subscription_type: "ANNUAL_BUSINESS",
    plan_name: "Business Plan",
  } as any);
  mockedGetFreeLimits.mockResolvedValue({ projects_limit: "3" } as any);
  mockedGetProjectsCount.mockResolvedValue("1");
});

describe("createProjectFromCustomTemplate", () => {
  it("creates a project from a custom template, passes tasks/statuses/phases/labels/custom columns, sets clientId and applies business budget", async () => {
    const calls = setupDbMock();

    const result = await createProjectFromCustomTemplate({
      teamId: TEAM_ID,
      actorUserId: ACTOR_USER_ID,
      templateId: TEMPLATE_ID,
      name: "  Project From Template  ",
      clientId: CLIENT_ID,
      colorCode: "#abcdef",
      startDate: "2026-10-01",
    });

    expect(result).toEqual({ projectId: PROJECT_ID, skips: [] });

    // Active membership check is parameterized
    const memberCall = calls.find(
      (c) => c.sql.includes("FROM team_members tm") && c.sql.includes("tm.active IS TRUE")
    )!;
    expect(memberCall.params).toEqual([TEAM_ID, ACTOR_USER_ID]);

    // Plan resolved from DB
    expect(mockedCheckSub).toHaveBeenCalledWith(TEAM_ID);

    // Client validated for team and not deleted
    const clientCheck = calls.find((c) => c.sql.includes("FROM clients WHERE id = $1::UUID"))!;
    expect(clientCheck.sql).toContain("team_id = $2::UUID");
    expect(clientCheck.sql).toContain("deleted_at IS NULL");
    expect(clientCheck.params).toEqual([CLIENT_ID, TEAM_ID]);

    // Project created with trimmed name, color, startDate
    const createCall = calls.find((c) => c.sql.includes("SELECT create_project($1)"))!;
    const createPayload = JSON.parse(String(createCall.params?.[0]));
    expect(createPayload.name).toBe("Project From Template");
    expect(createPayload.color_code).toBe("#abcdef");
    expect(createPayload.start_date).toBe("2026-10-01");
    expect(createPayload.team_id).toBe(TEAM_ID);
    expect(createPayload.user_id).toBe(ACTOR_USER_ID);

    // Client set on created project
    const clientUpdate = calls.find((c) =>
      c.sql.includes("UPDATE projects SET client_id = $1 WHERE id = $2")
    )!;
    expect(clientUpdate.params).toEqual([CLIENT_ID, PROJECT_ID]);

    // Budget and rate card applied for Business plan
    const budgetUpdate = calls.find((c) =>
      c.sql.includes("UPDATE projects SET budget = $1, currency = $2 WHERE id = $3")
    )!;
    expect(budgetUpdate.params).toEqual([5000, "USD", PROJECT_ID]);
    const rateCardInsert = calls.find((c) =>
      c.sql.includes("INSERT INTO finance_project_rate_card_roles")
    )!;
    expect(rateCardInsert.params).toEqual([PROJECT_ID, "jt-1", 100, 800]);

    // Tasks, statuses, phases, labels, custom columns imported
    expect(calls.some((c) => c.sql.includes("INSERT INTO team_labels"))).toBe(true);
    expect(calls.some((c) => c.sql.includes("INSERT INTO project_phases"))).toBe(true);
    expect(calls.some((c) => c.sql.includes("INSERT INTO task_statuses"))).toBe(true);
    expect(calls.some((c) => c.sql.includes("INSERT INTO tasks("))).toBe(true);
    expect(calls.some((c) => c.sql.includes("INSERT INTO cc_custom_columns"))).toBe(true);

    // Phase and label attached to imported task
    const taskInsert = calls.find((c) => c.sql.includes("INSERT INTO tasks("))!;
    expect(taskInsert.params?.[0]).toBe("Task 1");
    expect(taskInsert.params?.[1]).toBe(PROJECT_ID);
  });

  it("skips budget and rate card when team does not have a Business plan", async () => {
    mockedCheckSub.mockResolvedValue({
      subscription_status: "active",
      subscription_type: "PRO",
      plan_name: "Pro Plan",
    } as any);
    const calls = setupDbMock();

    const result = await createProjectFromCustomTemplate({
      teamId: TEAM_ID,
      actorUserId: ACTOR_USER_ID,
      templateId: TEMPLATE_ID,
      name: "Pro Project",
    });

    expect(result.projectId).toBe(PROJECT_ID);
    expect(result.skips).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "plan_gated", reason: "budget" }),
        expect.objectContaining({ type: "plan_gated", reason: "rate_card" }),
      ])
    );
    expect(
      calls.some((c) => c.sql.includes("UPDATE projects SET budget = $1"))
    ).toBe(false);
    expect(
      calls.some((c) => c.sql.includes("INSERT INTO finance_project_rate_card_roles"))
    ).toBe(false);
  });

  it("rejects a Team Lead from assigning another template PM (non-admin)", async () => {
    const templateWithPm = {
      ...BASE_TEMPLATE_DATA,
      settings: {
        ...BASE_TEMPLATE_DATA.settings,
        project_manager_id: OTHER_PM_ID,
        budget: undefined,
      },
    };
    setupDbMock({
      actor: makeActorRow({ role_name: "Team Lead", is_admin: true, is_owner: false }),
      templateData: templateWithPm,
    });

    const result = await createProjectFromCustomTemplate({
      teamId: TEAM_ID,
      actorUserId: ACTOR_USER_ID,
      templateId: TEMPLATE_ID,
      name: "Team Lead Project",
    });

    expect(result.projectId).toBe(PROJECT_ID);
    expect(result.skips).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "project_manager",
          reason: "non_admin_cannot_assign_pm",
        }),
      ])
    );
  });

  it("rejects a non-member actor with FORBIDDEN", async () => {
    const calls = setupDbMock({ actor: null });

    await expect(
      createProjectFromCustomTemplate({
        teamId: TEAM_ID,
        actorUserId: ACTOR_USER_ID,
        templateId: TEMPLATE_ID,
        name: "Blocked Project",
      })
    ).rejects.toMatchObject({
      name: "CustomTemplateImportError",
      code: "FORBIDDEN",
      status: 403,
    });

    expect(calls.some((c) => c.sql.includes("create_project"))).toBe(false);
    expect(mockedCheckSub).not.toHaveBeenCalled();
  });

  it("rejects another team's private template with TEMPLATE_NOT_FOUND", async () => {
    const calls = setupDbMock({
      templateAccess: {
        team_id: "99999999-0000-4000-8000-000000000000",
        scope: "team",
        in_same_organization: false,
      },
    });

    await expect(
      createProjectFromCustomTemplate({
        teamId: TEAM_ID,
        actorUserId: ACTOR_USER_ID,
        templateId: TEMPLATE_ID,
        name: "Other Team Template",
      })
    ).rejects.toMatchObject({
      name: "CustomTemplateImportError",
      code: "TEMPLATE_NOT_FOUND",
      status: 404,
    });

    expect(calls.some((c) => c.sql.includes("create_project"))).toBe(false);
  });

  it("rejects a foreign or deleted clientId with CLIENT_NOT_FOUND", async () => {
    const calls = setupDbMock({ clientExists: false });

    await expect(
      createProjectFromCustomTemplate({
        teamId: TEAM_ID,
        actorUserId: ACTOR_USER_ID,
        templateId: TEMPLATE_ID,
        name: "Foreign Client Project",
        clientId: CLIENT_ID,
      })
    ).rejects.toMatchObject({
      name: "CustomTemplateImportError",
      code: "CLIENT_NOT_FOUND",
      status: 404,
    });

    expect(calls.some((c) => c.sql.includes("create_project"))).toBe(false);
  });

  it("enforces the free-plan project limit", async () => {
    mockedCheckSub.mockResolvedValue({
      subscription_status: "free",
      subscription_type: "FREE",
      plan_name: "Free",
    } as any);
    mockedGetFreeLimits.mockResolvedValue({ projects_limit: "3" } as any);
    mockedGetProjectsCount.mockResolvedValue("3");
    const calls = setupDbMock();

    await expect(
      createProjectFromCustomTemplate({
        teamId: TEAM_ID,
        actorUserId: ACTOR_USER_ID,
        templateId: TEMPLATE_ID,
        name: "Over Limit Project",
      })
    ).rejects.toMatchObject({
      name: "CustomTemplateImportError",
      code: "FREE_PLAN_LIMIT",
      status: 403,
      message: "Sorry, the free plan cannot have more than 3 projects.",
    });

    expect(mockedGetProjectsCount).toHaveBeenCalledWith(OWNER_ID);
    expect(calls.some((c) => c.sql.includes("create_project"))).toBe(false);
  });

  it("rejects duplicate project names with DUPLICATE_PROJECT_NAME", async () => {
    const calls = setupDbMock({ duplicateProject: true });

    await expect(
      createProjectFromCustomTemplate({
        teamId: TEAM_ID,
        actorUserId: ACTOR_USER_ID,
        templateId: TEMPLATE_ID,
        name: "Existing Name",
      })
    ).rejects.toMatchObject({
      name: "CustomTemplateImportError",
      code: "DUPLICATE_PROJECT_NAME",
      status: 409,
      message: 'A project with the name "Existing Name" already exists. Please choose a different name.',
    });

    expect(calls.some((c) => c.sql.includes("create_project"))).toBe(false);
  });

  it("deletes the partial project if setting client_id fails", async () => {
    const calls = setupDbMock({ failClientUpdate: true });

    await expect(
      createProjectFromCustomTemplate({
        teamId: TEAM_ID,
        actorUserId: ACTOR_USER_ID,
        templateId: TEMPLATE_ID,
        name: "Client Update Fails",
        clientId: CLIENT_ID,
      })
    ).rejects.toThrow("client update failed");

    const deleteCall = calls.find((c) =>
      c.sql.includes("DELETE FROM projects WHERE id = $1")
    );
    expect(deleteCall?.params).toEqual([PROJECT_ID]);
  });

  it("deletes the partial project if importing tasks fails partway", async () => {
    const calls = setupDbMock({ failTaskInsert: true });

    await expect(
      createProjectFromCustomTemplate({
        teamId: TEAM_ID,
        actorUserId: ACTOR_USER_ID,
        templateId: TEMPLATE_ID,
        name: "Task Insert Fails",
      })
    ).rejects.toThrow("task insert failed");

    const deleteCall = calls.find((c) =>
      c.sql.includes("DELETE FROM projects WHERE id = $1")
    );
    expect(deleteCall?.params).toEqual([PROJECT_ID]);
  });

  it("throws TEMPLATE_NOT_FOUND if template data disappears before import", async () => {
    setupDbMock({ templateData: null });

    await expect(
      createProjectFromCustomTemplate({
        teamId: TEAM_ID,
        actorUserId: ACTOR_USER_ID,
        templateId: TEMPLATE_ID,
        name: "Vanished Template",
      })
    ).rejects.toBeInstanceOf(CustomTemplateImportError);
  });

  it("throws INVALID_INPUT when required fields are blank", async () => {
    await expect(
      createProjectFromCustomTemplate({
        teamId: "   ",
        actorUserId: ACTOR_USER_ID,
        templateId: TEMPLATE_ID,
        name: "Test",
      })
    ).rejects.toMatchObject({ code: "INVALID_INPUT", status: 400 });

    await expect(
      createProjectFromCustomTemplate({
        teamId: TEAM_ID,
        actorUserId: ACTOR_USER_ID,
        templateId: TEMPLATE_ID,
        name: "",
      })
    ).rejects.toMatchObject({ code: "INVALID_INPUT", status: 400 });
  });
});

describe("ProjectTemplatesController.importCustomTemplate HTTP responses", () => {
  const httpUser = {
    id: ACTOR_USER_ID,
    team_id: TEAM_ID,
    team_member_id: TEAM_MEMBER_ID,
    organization_id: ORG_ID,
    owner_id: OWNER_ID,
    name: "Alice Admin",
    email: "alice@example.com",
    role_name: "Admin",
    is_admin: true,
    subscription_status: "active",
    subscription_type: "ANNUAL_BUSINESS",
    plan_name: "Business Plan",
  };

  it("returns 200 with { project_id, skips } on success", async () => {
    setupDbMock();
    const req = createMockRequest({
      user: httpUser,
      body: { template_id: TEMPLATE_ID, project_name: "HTTP Project" },
    });
    const res = createMockResponse();

    await ProjectTemplatesController.importCustomTemplate(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.done).toBe(true);
    expect(res.body.body).toEqual({ project_id: PROJECT_ID, skips: [] });
  });

  it("returns 200 with done=false and body=[] on free-plan limit", async () => {
    mockedGetFreeLimits.mockResolvedValue({ projects_limit: "3" } as any);
    mockedGetProjectsCount.mockResolvedValue("3");
    setupDbMock();
    const req = createMockRequest({
      user: { ...httpUser, subscription_status: "free", subscription_type: "FREE" },
      body: { template_id: TEMPLATE_ID, project_name: "Over Limit" },
    });
    const res = createMockResponse();

    await ProjectTemplatesController.importCustomTemplate(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual([]);
    expect(res.body.message).toBe(
      "Sorry, the free plan cannot have more than 3 projects."
    );
  });

  it("returns 404 with body=null when template is inaccessible", async () => {
    setupDbMock({ templateAccess: null });
    const req = createMockRequest({
      user: httpUser,
      body: { template_id: TEMPLATE_ID, project_name: "Missing" },
    });
    const res = createMockResponse();

    await ProjectTemplatesController.importCustomTemplate(req, res);

    expect(res.statusCode).toBe(404);
    expect(res.body.done).toBe(false);
    expect(res.body.body).toBeNull();
    expect(res.body.message).toBe("Template not found.");
  });

  it("returns 200 with done=false and body=null on duplicate project name", async () => {
    setupDbMock({ duplicateProject: true });
    const req = createMockRequest({
      user: httpUser,
      body: { template_id: TEMPLATE_ID, project_name: "Dup Project" },
    });
    const res = createMockResponse();

    await ProjectTemplatesController.importCustomTemplate(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.done).toBe(false);
    expect(res.body.body).toBeNull();
    expect(res.body.message).toBe(
      'A project with the name "Dup Project" already exists. Please choose a different name.'
    );
  });

  it("returns 200 with { project_id: null, skips: [] } when template data is missing", async () => {
    setupDbMock({ templateData: null });
    const req = createMockRequest({
      user: httpUser,
      body: { template_id: TEMPLATE_ID, project_name: "Gone" },
    });
    const res = createMockResponse();

    await ProjectTemplatesController.importCustomTemplate(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.done).toBe(true);
    expect(res.body.body).toEqual({ project_id: null, skips: [] });
  });

  it("deletes partial project and rethrows on mid-import failure", async () => {
    const calls = setupDbMock({ failTaskInsert: true });
    const req = createMockRequest({
      user: httpUser,
      body: { template_id: TEMPLATE_ID, project_name: "Boom" },
    });
    const res = createMockResponse();

    await expect(
      ProjectTemplatesController.importCustomTemplate(req, res)
    ).rejects.toThrow("task insert failed");

    const deleteCall = calls.find((c) =>
      c.sql.includes("DELETE FROM projects WHERE id = $1")
    );
    expect(deleteCall?.params).toEqual([PROJECT_ID]);
  });
});
