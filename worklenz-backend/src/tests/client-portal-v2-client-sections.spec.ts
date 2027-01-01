jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/email", () => ({ __esModule: true, sendEmail: jest.fn(), sendEmailEnhanced: jest.fn(), EmailRequest: jest.fn() }));
jest.mock("../cron_jobs/helpers", () => ({ __esModule: true, getClientPortalBaseUrl: () => "https://portal.test" }));

import db from "../config/db";
import { getClientSectionSettings, getClientSections } from "../services/client-portal-v2/client-sections";
import { notifyClientUsers } from "../services/client-portal-v2/notify.service";
import { IO } from "../shared/io";
import { createQueryResult } from "./utils/db-mock";

const query = db.query as jest.Mock;
const answer = (row: Record<string, unknown> | null) => {
  query.mockReset();
  query.mockImplementation(async (sql: string) =>
    createQueryResult(/client_portal_client_settings/.test(sql) && row ? [row] : [])
  );
};

describe("what a client gets", () => {
  it("is everything but invoices for a workspace that never saved settings", async () => {
    answer(null);
    expect(await getClientSections(db as never, "team-1", "client-1")).toEqual({ progress: true, tasks: true, files: true, invoices: false });
  });

  it("is the client's own setting where it has one, and the workspace's elsewhere", async () => {
    answer({ show_progress: false, show_tasks: true, show_files: false, show_invoices: false, own_progress: null, own_tasks: false, own_files: true, own_invoices: null });
    expect(await getClientSections(db as never, "team-1", "client-1")).toEqual({ progress: false, tasks: false, files: true, invoices: false });
    expect((await getClientSectionSettings(db as never, "team-1", "client-1")).overrides).toEqual({ progress: null, tasks: false, files: true, invoices: null });
  });
});

describe("telling a client about an item", () => {
  const notify = async (type: string, row: Record<string, unknown>) => {
    answer(row);
    await notifyClientUsers({
      teamId: "team-1", clientId: "client-1", projectId: "project-1", referenceId: "item-1", type, title: "New", message: "Something", event: "file_shared",
    } as never);
    return query.mock.calls.some(([sql]) => /INSERT INTO client_portal_notifications/.test(String(sql)));
  };

  it.each([["file", "files"], ["milestone", "progress"]])("skips a %s when the client does not get that section", async (type, section) => {
    expect(await notify(type, { [`show_${section}`]: false })).toBe(false);
    expect(await notify(type, { [`show_${section}`]: false, [`own_${section}`]: true })).toBe(true);
  });

  it("still refreshes staff screens when the list of staff cannot be loaded", async () => {
    const room = jest.spyOn(IO, "emitToRoom").mockImplementation(() => undefined as never);
    query.mockReset().mockImplementation(async (sql: string) => {
      if (/client_portal_client_settings/.test(sql)) return createQueryResult([{ show_files: false }]);
      throw new Error("database is busy");
    });
    await notifyClientUsers({ teamId: "team-1", clientId: "client-1", type: "file", title: "New", message: "Something" } as never);
    expect(room).toHaveBeenCalledWith("client_portal_team:team-1", "client_portal:data_updated", expect.objectContaining({ type: "file" }));
    room.mockRestore();
  });

  it("always tells them about an approval", async () => {
    expect(await notify("approval", { show_progress: false, show_tasks: false, show_files: false })).toBe(true);
  });
});
