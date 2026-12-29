import db from "../config/db";
import LabelsController from "../controllers/labels-controller";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));

const mockedConnect = (db as any).pool.connect as jest.Mock;

const labelId = "label-1";

/** A pooled client that answers the delete flow's queries from the given usage counts. */
const createClient = (usage: { task?: number; templateTask?: number; template?: number }) => {
  const client = {
    release: jest.fn(),
    query: jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("FROM team_labels") && sql.includes("FOR UPDATE")) {
        return { rows: [{ id: labelId, name: "Release" }] };
      }
      const counts: Record<string, number | undefined> = {
        task_labels: usage.task,
        cpt_task_labels: usage.templateTask,
        cpt_labels: usage.template,
      };
      const count = sql.match(/SELECT COUNT\(\*\) AS count FROM (\w+)/);
      if (count) return { rows: [{ count: String(counts[count[1]] ?? 0) }] };
      if (sql.startsWith("DELETE FROM team_labels")) return { rowCount: 1, rows: [] };
      return { rowCount: 0, rows: [] };
    }),
  };
  mockedConnect.mockResolvedValue(client);
  return client;
};

const statementsOf = (client: { query: jest.Mock }) => client.query.mock.calls.map(call => call[0] as string);

describe("LabelsController.deleteById template label usage (#1267)", () => {
  beforeEach(() => mockedConnect.mockReset());

  it("locks the label and counts usage inside the transaction", async () => {
    const client = createClient({});
    const res = createMockResponse();

    await LabelsController.deleteById(createMockRequest({ params: { id: labelId } }), res);

    const statements = statementsOf(client);
    expect(statements[0]).toBe("BEGIN");
    expect(statements[1]).toContain("FOR UPDATE");
    expect(statements.findIndex(q => q.includes("COUNT(*)"))).toBeGreaterThan(1);
    expect(statements).toContain("COMMIT");
    expect(res.body).toMatchObject({ done: true, message: "Label deleted successfully" });
  });

  it("warns before deleting a label that is only saved on a project template", async () => {
    const client = createClient({ template: 1 });
    const res = createMockResponse();

    await LabelsController.deleteById(createMockRequest({ params: { id: labelId } }), res);

    const statements = statementsOf(client);
    expect(statements).toContain("ROLLBACK");
    expect(statements.some(q => q.startsWith("DELETE"))).toBe(false);
    expect(res.body).toMatchObject({
      done: false,
      body: { inUse: true, templateUsageCount: 1, totalUsage: 1 },
      message: "This label is currently used by 1 template. Deleting it will remove the label from all of them.",
    });
    expect(client.release).toHaveBeenCalled();
  });

  it("names tasks and templates separately in the warning", async () => {
    createClient({ task: 2, templateTask: 1, template: 3 });
    const res = createMockResponse();

    await LabelsController.deleteById(createMockRequest({ params: { id: labelId } }), res);

    expect(res.body.message).toBe(
      "This label is currently used by 3 tasks and 3 templates. Deleting it will remove the label from all of them."
    );
  });

  it("removes this label's template links and commits when force deleting", async () => {
    const client = createClient({ template: 1 });
    const res = createMockResponse();

    await LabelsController.deleteById(
      createMockRequest({ params: { id: labelId }, query: { force: "true" } }),
      res
    );

    const linkDelete = client.query.mock.calls.find(([sql]) => sql === "DELETE FROM cpt_labels WHERE label_id = $1");
    expect(linkDelete?.[1]).toEqual([labelId]);

    const statements = statementsOf(client);
    expect(statements.indexOf("DELETE FROM cpt_labels WHERE label_id = $1")).toBeLessThan(
      statements.findIndex(q => q.startsWith("DELETE FROM team_labels"))
    );
    expect(statements).toContain("COMMIT");
    expect(statements).not.toContain("ROLLBACK");
    expect(res.body).toMatchObject({
      done: true,
      body: { deletedCount: 1 },
      message: "Label deleted successfully. Removed from 1 template.",
    });
  });
});
