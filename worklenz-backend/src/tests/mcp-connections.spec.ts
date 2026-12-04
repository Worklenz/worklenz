process.env.FRONTEND_URL = "app.example.com";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn(), isLocalServer: () => false }));
jest.mock("../shared/entitlements/gates", () => ({ canUseFeature: jest.fn(), teamCanUseFeature: jest.fn() }));

import db from "../config/db";
import McpConnectionsController from "../controllers/mcp-connections-controller";
import { canUseFeature } from "../shared/entitlements/gates";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const mockedDb = db as jest.Mocked<typeof db>;
const mockedCanUse = canUseFeature as jest.Mock;

const user = (overrides: Record<string, unknown> = {}) => ({
  id: "00000000-0000-0000-0000-000000000001",
  team_id: "00000000-0000-0000-0000-000000000002",
  organization_id: "00000000-0000-0000-0000-000000000003",
  team_name: "Acme",
  is_guest: false,
  is_admin: false,
  owner: false,
  ...overrides,
});

describe("McpConnectionsController", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockedCanUse.mockReturnValue(true);
    mockedDb.query.mockResolvedValue({ rows: [] } as never);
  });

  it("lists only the current user's connections for non-admin members", async () => {
    mockedDb.query.mockResolvedValueOnce({
      rows: [{ id: "conn-1", client_name: "Claude", scopes: ["read"] }],
    } as never);

    const req = createMockRequest({ user: user() });
    const res = createMockResponse();
    await McpConnectionsController.list(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.done).toBe(true);
    expect(res.body.body).toMatchObject({
      mcp_url: "https://app.example.com/mcp",
      can_use_mcp: true,
      is_admin: false,
      my_connections: [{ id: "conn-1", client_name: "Claude", scopes: ["read"] }],
      workspace_connections: [],
    });
    expect(mockedDb.query).toHaveBeenCalledTimes(1);
  });

  it("includes workspace connections for admins", async () => {
    mockedDb.query
      .mockResolvedValueOnce({ rows: [{ id: "conn-1", client_name: "Claude" }] } as never)
      .mockResolvedValueOnce({
        rows: [
          { id: "conn-1", client_name: "Claude", user_name: "Alex", is_own: true },
          { id: "conn-2", client_name: "Cursor", user_name: "Sam", is_own: false },
        ],
      } as never);

    const req = createMockRequest({ user: user({ is_admin: true }) });
    const res = createMockResponse();
    await McpConnectionsController.list(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.body.is_admin).toBe(true);
    expect(res.body.body.workspace_connections).toHaveLength(2);
  });

  it("rejects invalid UUIDs on revoke", async () => {
    const req = createMockRequest({ user: user(), params: { id: "not-a-uuid" } });
    const res = createMockResponse();
    await McpConnectionsController.revoke(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.done).toBe(false);
    expect(mockedDb.query).not.toHaveBeenCalled();
  });

  it("returns 404 when revoking a missing or unauthorized connection", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [] } as never);
    const req = createMockRequest({
      user: user(),
      params: { id: "00000000-0000-0000-0000-000000000099" },
    });
    const res = createMockResponse();
    await McpConnectionsController.revoke(req, res);

    expect(res.statusCode).toBe(404);
    expect(mockedDb.query).toHaveBeenCalledWith(
      expect.stringContaining("SET revoked_at = NOW()"),
      [
        "00000000-0000-0000-0000-000000000099",
        "00000000-0000-0000-0000-000000000001",
        "00000000-0000-0000-0000-000000000002",
        false,
      ]
    );
  });

  it("revokes a connection and records revoked_by", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [{ id: "00000000-0000-0000-0000-000000000099" }] } as never);
    const req = createMockRequest({
      user: user({ owner: true }),
      params: { id: "00000000-0000-0000-0000-000000000099" },
    });
    const res = createMockResponse();
    await McpConnectionsController.revoke(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.done).toBe(true);
    expect(mockedDb.query).toHaveBeenCalledWith(
      expect.stringContaining("revoked_by = $2"),
      [
        "00000000-0000-0000-0000-000000000099",
        "00000000-0000-0000-0000-000000000001",
        "00000000-0000-0000-0000-000000000002",
        true,
      ]
    );
  });
});
