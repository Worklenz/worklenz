import { requireSlackConfigProjectSettings } from "../middlewares/validators/require-slack-config-project-permission";
import db from "../config/db";
import { getProjectAccessForRequest } from "../shared/project-access";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/project-access", () => ({ getProjectAccessForRequest: jest.fn() }));

const access = (settings: boolean) => ({ permissions: { settings } }) as never;

describe("Slack channel config project permission", () => {
  beforeEach(() => jest.clearAllMocks());

  it("lets project managers create a channel for their project", async () => {
    (getProjectAccessForRequest as jest.Mock).mockResolvedValue(access(true));
    const next = jest.fn();
    const req = createMockRequest({ body: { projectId: "project-1" } });
    await requireSlackConfigProjectSettings(req, createMockResponse(), next);
    expect(getProjectAccessForRequest).toHaveBeenCalledWith(req, "project-1");
    expect(next).toHaveBeenCalledWith();
  });

  it("refuses to create a channel without project settings access", async () => {
    (getProjectAccessForRequest as jest.Mock).mockResolvedValue(access(false));
    const next = jest.fn();
    const res = createMockResponse();
    await requireSlackConfigProjectSettings(createMockRequest({ body: { projectId: "project-1" } }), res, next);
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("checks the project the existing config belongs to", async () => {
    (db.query as jest.Mock).mockResolvedValue({ rows: [{ project_id: "project-2" }] });
    (getProjectAccessForRequest as jest.Mock).mockResolvedValue(access(false));
    const next = jest.fn();
    const res = createMockResponse();
    // A project id in the body must not override the config's own project.
    const req = createMockRequest({ params: { configId: "config-1" }, body: { projectId: "project-1" } });
    await requireSlackConfigProjectSettings(req, res, next);
    expect(getProjectAccessForRequest).toHaveBeenCalledWith(req, "project-2");
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown config and 400 without a project", async () => {
    (db.query as jest.Mock).mockResolvedValue({ rows: [] });
    const missing = createMockResponse();
    await requireSlackConfigProjectSettings(createMockRequest({ params: { configId: "nope" } }), missing, jest.fn());
    expect(missing.statusCode).toBe(404);
    const noProject = createMockResponse();
    await requireSlackConfigProjectSettings(createMockRequest({ body: {} }), noProject, jest.fn());
    expect(noProject.statusCode).toBe(400);
    expect(getProjectAccessForRequest).not.toHaveBeenCalled();
  });
});
