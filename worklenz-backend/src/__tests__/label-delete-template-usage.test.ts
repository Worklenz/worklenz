import db from "../config/db";
import LabelsController from "../controllers/labels-controller";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));

const mockedQuery = db.query as jest.Mock;
const mockedConnect = (db as any).pool.connect as jest.Mock;

const labelId = "label-1";
const countRows = (count: number) => ({ rows: [{ count: String(count) }] });

describe("LabelsController.deleteById template label usage (#1267)", () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedConnect.mockReset();
  });

  const queueLookups = (templateUsage: number) => {
    mockedQuery
      .mockResolvedValueOnce({ rows: [{ id: labelId, name: "Release" }] })
      .mockResolvedValueOnce(countRows(0)) // task_labels
      .mockResolvedValueOnce(countRows(0)) // cpt_task_labels
      .mockResolvedValueOnce(countRows(templateUsage)); // cpt_labels
  };

  it("warns before deleting a label that is only saved on a project template", async () => {
    queueLookups(2);
    const res = createMockResponse();

    await LabelsController.deleteById(createMockRequest({ params: { id: labelId } }), res);

    expect(mockedQuery.mock.calls[3][0]).toContain("FROM cpt_labels");
    expect(mockedConnect).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({
      done: false,
      body: { inUse: true, templateUsageCount: 2, totalUsage: 2 },
    });
  });

  it("removes template label links when force deleting", async () => {
    queueLookups(1);
    const client = { query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }), release: jest.fn() };
    mockedConnect.mockResolvedValue(client);
    const res = createMockResponse();

    await LabelsController.deleteById(
      createMockRequest({ params: { id: labelId }, query: { force: "true" } }),
      res
    );

    const statements = client.query.mock.calls.map(call => call[0]);
    expect(statements).toContain("DELETE FROM cpt_labels WHERE label_id = $1");
    expect(statements.indexOf("DELETE FROM cpt_labels WHERE label_id = $1")).toBeLessThan(
      statements.findIndex((q: string) => q.includes("DELETE FROM team_labels"))
    );
  });
});
