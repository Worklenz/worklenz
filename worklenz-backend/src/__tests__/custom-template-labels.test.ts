import db from "../config/db";
import ProjectTemplatesControllerBase from "../controllers/project-templates/project-templates-base";
import { createQueryResult } from "../tests/utils/db-mock";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../decorators/handle-exceptions", () => ({
  __esModule: true,
  default: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) => descriptor,
}));

class TestTemplates extends ProjectTemplatesControllerBase {
  static insertTemplateLabels = this.insertCustomTemplateLabels;
  static insertTaskLabels = this.insertCustomTemplateTaskLabels;
  static insertProjectTaskLabel = this.insertTaskLabel;
  static insertLabelsForTeam = this.insertTeamLabels;
  static mergeLabels = this.mergeTemplateAndTaskLabels;
}

const query = db.query as jest.MockedFunction<typeof db.query>;
beforeEach(() => jest.clearAllMocks());

test("insertCustomTemplateLabels prefers exact case match before id", async () => {
  query.mockResolvedValue(createQueryResult([]));
  await TestTemplates.insertTemplateLabels(
    [{ name: "Bug", color_code: "#ff0000" }],
    "template-1",
    "team-1"
  );
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).toContain("ORDER BY (tl.name = $3) DESC, tl.id");
  expect(query.mock.calls[0][0]).toContain("ON CONFLICT (template_id, label_id) DO NOTHING");
  expect(query.mock.calls[0][1]).toEqual(["template-1", "team-1", "Bug"]);
});

test("insertCustomTemplateTaskLabels inserts into both cpt_task_labels and cpt_template_labels", async () => {
  query.mockResolvedValue(createQueryResult([]));
  await TestTemplates.insertTaskLabels(
    "task-1",
    [{ name: "Feature", color_code: "#00ff00" }],
    "team-1"
  );
  expect(query).toHaveBeenCalledTimes(1);
  const sql = query.mock.calls[0][0];
  expect(sql).toContain("INSERT INTO cpt_task_labels (task_id, label_id)");
  expect(sql).toContain("INSERT INTO cpt_template_labels (template_id, label_id)");
  expect(sql).toContain("cpt.team_id = $3");
  expect(sql).toContain("ORDER BY (tl.name = $2) DESC, tl.id");
  expect(sql).toContain("ON CONFLICT (task_id, label_id) DO NOTHING");
  expect(sql).toContain("ON CONFLICT (template_id, label_id) DO NOTHING");
  expect(query.mock.calls[0][1]).toEqual(["task-1", "Feature", "team-1"]);
});

test("mergeTemplateAndTaskLabels combines definition and task labels case-insensitively", () => {
  const merged = TestTemplates.mergeLabels(
    [{ name: "Bug", color_code: "#ff0000" }],
    [
      { name: "T1", labels: [{ name: "bug", color_code: "#111111" }, { name: "Urgent", color_code: "#222222" }] },
      { name: "T2", labels: [{ name: "  urgent " }, { name: "" }] },
    ]
  );
  expect(merged).toEqual([
    { name: "Bug", color_code: "#ff0000" },
    { name: "Urgent", color_code: "#222222" },
  ]);
});

test("mergeTemplateAndTaskLabels matches PostgreSQL TRIM by not collapsing tab-prefixed labels", () => {
  const merged = TestTemplates.mergeLabels(
    [{ name: "\tBug", color_code: "#111111" }],
    [{ name: "T1", labels: [{ name: "Bug", color_code: "#ff0000" }] }]
  );
  expect(merged).toEqual([
    { name: "\tBug", color_code: "#111111" },
    { name: "Bug", color_code: "#ff0000" },
  ]);
});

test("insertTeamLabels fills fallback hex color and skips blank names", async () => {
  query.mockResolvedValue(createQueryResult([]));
  await TestTemplates.insertLabelsForTeam(
    [{ name: "   " }, { name: "Urgent" }],
    "team-2"
  );
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][1]?.[0]).toBe("Urgent");
  expect(query.mock.calls[0][1]?.[1]).toMatch(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  expect(query.mock.calls[0][1]?.[2]).toBe("team-2");
});

test("insertTaskLabel matches case-insensitively preferring exact case", async () => {
  query.mockResolvedValue(createQueryResult([]));
  await TestTemplates.insertProjectTaskLabel("task-1", "Bug", "team-2");
  expect(query).toHaveBeenCalledTimes(1);
  const sql = query.mock.calls[0][0];
  expect(sql).toContain("LOWER(TRIM(tl.name)) = LOWER(TRIM($2))");
  expect(sql).toContain("ORDER BY (tl.name = $2) DESC, tl.id");
  expect(sql).toContain("ON CONFLICT (task_id, label_id) DO NOTHING");
  expect(query.mock.calls[0][1]).toEqual(["task-1", "Bug", "team-2"]);
});
