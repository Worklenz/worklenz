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
  it("keeps the record of an upload it could not delete, for a day", async () => {
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    const rows = [
      { id: "gone", created_at: hoursAgo(1) },
      { id: "stuck", created_at: hoursAgo(1) },
      { id: "stuck-old", created_at: hoursAgo(25) },
    ];
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ acquired: true }] };
      if (/SELECT[\s\S]*FROM project_files\b/.test(sql)) return { rows, rowCount: rows.length };
      if (/SELECT[\s\S]*FROM project_file_versions\b/.test(sql)) {
        const versions = rows.map(row => ({ ...row, storage_key: row.id }));
        return { rows: versions, rowCount: versions.length };
      }
      return { rows: [], rowCount: 0 };
    });
    mockDelete.mockImplementation(async (key: string) => key === "gone");

    await onCleanupTick();

    for (const table of ["project_files", "project_file_versions"]) {
      const call = mockQuery.mock.calls.find(([sql]) => sql.startsWith(`DELETE FROM ${table} `));
      expect(call?.[1][0].sort()).toEqual(["gone", "stuck-old"]);
      expect(call?.[0]).toContain("status = 'pending'");
    }
  });
});
