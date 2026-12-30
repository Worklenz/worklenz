import { randomUUID } from "crypto";
import { Client } from "pg";
import db from "../config/db";
import ProjectTemplatesController from "../controllers/project-templates/pt-templates-controller";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

// Needs a fully migrated Worklenz database. Each test runs in a transaction that is rolled back.
const integration = process.env.TEST_TEMPLATE_LABELS_DATABASE_URL ? describe : describe.skip;

integration("custom project template labels (#1267)", () => {
  let client: Client;
  let user: { id: string; team_id: string };
  let templateId: string;
  let todoCategoryId: string;

  const definition = (overrides: Record<string, unknown> = {}) => ({
    name: "Copy of Sprint 4",
    phase_label: "Phase",
    color_code: "#1890ff",
    phases: [],
    status: [{ name: "To Do", category_id: todoCategoryId, sort_order: 0 }],
    labels: [],
    tasks: [],
    ...overrides,
  });

  const task = (labels: { name: string }[] = []) => {
    const id = randomUUID();
    return {
      id,
      original_task_id: id,
      name: "Testing and Verification",
      status_name: "To Do",
      priority_name: "Medium",
      phases: [],
      parent_task_id: null,
      description: null,
      total_minutes: 0,
      labels,
      task_no: 1,
      sort_order: 0,
    };
  };

  const saveDefinition = async (body: Record<string, unknown>) => {
    const res = createMockResponse();
    await ProjectTemplatesController.updateCustomTemplateDefinition(
      createMockRequest({ user, params: { id: templateId }, body }),
      res
    );
    expect(res.body).toMatchObject({ done: true });
  };

  const previewLabels = async () => {
    const res = createMockResponse();
    await ProjectTemplatesController.getCustomTemplateById(
      createMockRequest({ user, params: { id: templateId } }),
      res
    );
    expect(res.body).toMatchObject({ done: true });
    return res.body.body.labels as { name: string; color_code: string }[];
  };

  beforeAll(async () => {
    client = new Client({ connectionString: process.env.TEST_TEMPLATE_LABELS_DATABASE_URL });
    await client.connect();
    (db.query as jest.Mock).mockImplementation((sql, params) => client.query(sql, params));
  });

  beforeEach(async () => {
    await client.query("BEGIN");
    const timezoneId = (await client.query("SELECT id FROM timezones LIMIT 1")).rows[0].id;
    const userId = (await client.query(
      "INSERT INTO users (name, email, timezone_id) VALUES ('Template Tester', $1, $2) RETURNING id",
      [`template-labels-${randomUUID()}@example.com`, timezoneId]
    )).rows[0].id;
    const teamId = (await client.query(
      "INSERT INTO teams (name, user_id) VALUES ('Template team', $1) RETURNING id",
      [userId]
    )).rows[0].id;
    user = { id: userId, team_id: teamId };
    todoCategoryId = (await client.query(
      "SELECT id FROM sys_task_status_categories WHERE is_todo IS TRUE LIMIT 1"
    )).rows[0].id;
    const created = await client.query("SELECT create_project_template($1) AS template", [
      JSON.stringify({ name: "Copy of Sprint 4", phase_label: "Phase", color_code: "#1890ff", team_id: teamId }),
    ]);
    templateId = created.rows[0].template.id;
  });

  afterEach(async () => {
    await client.query("ROLLBACK");
  });

  afterAll(async () => {
    await client.end();
  });

  it("shows a label added in the editor in the template preview and in team labels", async () => {
    await saveDefinition(definition({
      labels: [{ name: "Release", color_code: "#13c2c2" }],
      tasks: [task()],
    }));

    expect(await previewLabels()).toEqual([{ name: "Release", color_code: "#13c2c2" }]);
    const teamLabels = await client.query("SELECT name FROM team_labels WHERE team_id = $1", [user.team_id]);
    expect(teamLabels.rows).toEqual([{ name: "Release" }]);
  });

  it("keeps template labels in editor order and removes them when a later save drops them", async () => {
    await saveDefinition(definition({
      labels: [
        { name: "Zeta", color_code: "#111111" },
        { name: "Alpha", color_code: "#222222" },
      ],
    }));
    expect((await previewLabels()).map(label => label.name)).toEqual(["Zeta", "Alpha"]);

    await saveDefinition(definition({ labels: [{ name: "Alpha", color_code: "#222222" }] }));
    expect((await previewLabels()).map(label => label.name)).toEqual(["Alpha"]);
  });

  it("keeps a task's label after the template is edited and saved again", async () => {
    await saveDefinition(definition({
      labels: [{ name: "Bug", color_code: "#ff0000" }],
      tasks: [task([{ name: "Bug" }])],
    }));

    const taskLabels = await client.query(
      `SELECT tl.name FROM cpt_task_labels ctl
         JOIN team_labels tl ON tl.id = ctl.label_id
         JOIN cpt_tasks t ON t.id = ctl.task_id
       WHERE t.template_id = $1`,
      [templateId]
    );
    expect(taskLabels.rows).toEqual([{ name: "Bug" }]);
  });

  it("links a task label whose case differs from the team label instead of failing the save", async () => {
    await client.query(
      "INSERT INTO team_labels (name, color_code, team_id) VALUES ('Bug', '#ff0000', $1)",
      [user.team_id]
    );

    await saveDefinition(definition({
      labels: [{ name: "bug", color_code: "#ff0000" }],
      tasks: [task([{ name: "bug" }, { name: "Missing" }])],
    }));

    expect(await previewLabels()).toEqual([{ name: "Bug", color_code: "#ff0000" }]);
    const teamLabels = await client.query("SELECT name FROM team_labels WHERE team_id = $1", [user.team_id]);
    expect(teamLabels.rows).toEqual([{ name: "Bug" }]);
  });

  it("keeps template labels when the template is duplicated", async () => {
    await saveDefinition(definition({ labels: [{ name: "Release", color_code: "#13c2c2" }] }));

    const res = createMockResponse();
    await ProjectTemplatesController.duplicateCustomTemplate(
      createMockRequest({ user, params: { id: templateId } }),
      res
    );
    expect(res.body).toMatchObject({ done: true });

    templateId = res.body.body.id;
    expect(await previewLabels()).toEqual([{ name: "Release", color_code: "#13c2c2" }]);
  });
});
