const mockQuery = jest.fn();
const mockDelete = jest.fn();

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { pool: { connect: async () => ({ query: mockQuery, release: jest.fn() }) } },
}));
jest.mock("../shared/storage", () => ({
  deleteUnconfirmedUpload: (key: string) => mockDelete(key),
  getProjectFileStorageKey: (_team: string, _project: string, id: string) => id,
}));

import { onCleanupTick } from "../cron_jobs/project-files-cleanup-job";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

describe("project files cleanup", () => {
  it("deletes a pending upload with its record, and keeps the record for a day when that fails", async () => {
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    const rows = [
      { id: "gone", created_at: hoursAgo(1) },
      { id: "stuck", created_at: hoursAgo(1) },
      { id: "stuck-old", created_at: hoursAgo(25) },
      { id: "confirmed-meanwhile", created_at: hoursAgo(1) },
    ].map(row => ({ ...row, storage_key: row.id }));
    const removed: string[] = [];
    let held: string | null = null;
    mockQuery.mockImplementation(async (sql: string, params?: any[]) => {
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ acquired: true }] };
      if (/SELECT[\s\S]*FROM project_file(s|_versions)\b/.test(sql)) return { rows, rowCount: rows.length };
      const table = /^DELETE FROM (project_files|project_file_versions) WHERE id = \$1 AND status = 'pending'/.exec(sql)?.[1];
      if (table) {
        held = params![0] === "confirmed-meanwhile" ? null : `${table}:${params![0]}`;
        return { rows: [], rowCount: held ? 1 : 0 };
      }
      if (sql === "COMMIT" && held) removed.push(held);
      return { rows: [], rowCount: 0 };
    });
    // The record is held while the files are deleted.
    mockDelete.mockImplementation(async (key: string) => held?.endsWith(`:${key}`) && key === "gone");

    await onCleanupTick();

    expect(removed).toEqual(["project_files:gone", "project_files:stuck-old", "project_file_versions:gone", "project_file_versions:stuck-old"]);
    expect(mockDelete).not.toHaveBeenCalledWith("confirmed-meanwhile");
  });
});
