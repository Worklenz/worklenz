jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import { applyTaskStatusChange } from "../services/task-status-change.service";

const run = async (message: string) => {
  const query = jest.fn(async (sql: string) => ({
    rows: sql.includes("handle_on_task_status_change") ? [{ res: { message } }] : [],
  }));
  await applyTaskStatusChange({ query }, { userId: "u", taskId: "t", newStatusId: "s" });
  return query.mock.calls.some(([sql]) => sql.includes("SET status_id"));
};

describe("applyTaskStatusChange", () => {
  it("writes the status itself only when the database function skipped the move", async () => {
    expect(await run("")).toBe(true);
    expect(await run("Kim transitioned a task")).toBe(false);
  });
});
