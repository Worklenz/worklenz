jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/email", () => ({ __esModule: true, sendEmail: jest.fn(), sendEmailEnhanced: jest.fn(), EmailRequest: jest.fn() }));
jest.mock("../cron_jobs/helpers", () => ({ __esModule: true, getClientPortalBaseUrl: () => "https://portal.test" }));
jest.mock("../shared/io", () => ({ __esModule: true, IO: { emit: jest.fn(), emitToRoom: jest.fn(), getInstance: () => null } }));

import db from "../config/db";
import { visibleClientIds } from "../controllers/client-portal/v2/portal-http";
import clientPortalStaffAccess from "../middlewares/client-portal-staff-access";
import portalAdminRouter from "../routes/apis/client-portal-v2-admin-router";
import { isPortalNonAdminAllowed } from "../routes/apis/clients-api-router";
import { buildThreadAccessSql, DiscussionScope } from "../services/client-portal-v2/discussion-access";
import { getStaffRecipients } from "../services/client-portal-v2/notify.service";
import { ACCOUNT_OWNER_RULES } from "../services/client-portal-v2/staff-access";
import { createQueryResult } from "./utils/db-mock";

const query = db.query as jest.Mock;

const TEAM = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const OWN = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";

/** Routes only a workspace Owner or Admin may use. A new route must be added here or to the rules. */
const ADMIN_ONLY = [
  "PUT /settings",
  "GET /overview",
  "GET /overview/layout",
  "PUT /overview/layout",
  "DELETE /overview/layout",
  "PUT /organizations/:organizationId/account-owner",
  "GET /organizations/:organizationId/delete-preview",
  "DELETE /organizations/:organizationId",
  "POST /organizations/:organizationId/restore",
  "POST /organizations/:organizationId/deactivate",
  "POST /organizations/:organizationId/reactivate",
  "POST /projects/:projectId/link-client",
  "GET /change-requests/billable",
  "GET /legacy-export/:module",
];

interface World {
  /** Clients this member is the account owner of. */
  owns?: string[];
  isGuest?: boolean;
  isActive?: boolean;
  /** Ids the ownership lookups find. */
  ownedIds?: string[];
}

const setWorld = ({ owns = [OWN], isGuest = false, isActive = true, ownedIds = [OWN] }: World = {}) => {
  query.mockReset();
  query.mockImplementation(async (sql: string, values: any[]) => {
    if (/FROM teams t\s+LEFT JOIN team_members/.test(sql)) {
      return createQueryResult([
        { team_member_id: MEMBER, is_active: isActive, is_guest: isGuest, is_owner: false, role_name: "Member", is_team_owner: false },
      ]);
    }
    if (/SELECT id FROM clients WHERE team_id/.test(sql)) return createQueryResult(owns.map(id => ({ id })));
    return createQueryResult(ownedIds.includes(values[0]) ? [{ ok: 1 }] : []);
  });
};

const call = async (method: string, path: string, over: Record<string, unknown> = {}) => {
  const req: any = {
    method,
    path: `/v2${path}`,
    query: {},
    body: {},
    user: { id: USER, team_id: TEAM, role_name: "Member" },
    ...over,
  };
  const res: any = { statusCode: 0 };
  res.status = jest.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.send = jest.fn(() => res);
  const sent = jest.fn();
  res.json = sent;
  const next = jest.fn();
  await clientPortalStaffAccess(req, res, next);
  return { passed: next.mock.calls.length > 0, status: res.statusCode as number, req, res, sent };
};

const routes = (portalAdminRouter as any).stack.flatMap((layer: any) =>
  layer.route ? Object.keys(layer.route.methods).map(method => ({ method: method.toUpperCase(), path: layer.route.path as string })) : []
) as Array<{ method: string; path: string }>;

const fill = (path: string, id: string) => path.replace(/:[A-Za-z]+/g, id);
const ruleFor = (method: string, path: string) =>
  ACCOUNT_OWNER_RULES.find(rule => rule.method === method && rule.pattern.test(`/v2${path}`));

beforeEach(() => setWorld());

describe("every admin route has a decided audience", () => {
  it.each(routes.map(route => [route.method, route.path]))("%s %s", (method, path) => {
    const example = fill(path, OWN);
    const audiences = [
      isPortalNonAdminAllowed(method, `/v2${example}`) && "own scope",
      ruleFor(method, example) && "account owner",
      ADMIN_ONLY.includes(`${method} ${path}`) && "admin",
    ].filter(Boolean);
    expect(audiences).toHaveLength(1);
  });

  it("has no rule left over from a removed route", () => {
    const examples = routes.map(route => ({ method: route.method, path: `/v2${fill(route.path, OWN)}` }));
    const unused = ACCOUNT_OWNER_RULES.filter(rule => !examples.some(e => e.method === rule.method && rule.pattern.test(e.path)));
    expect(unused).toEqual([]);
  });
});

describe("Owners and Admins", () => {
  it.each(["Owner", "Admin"])("lets %s use an admin route without a client filter", async role_name => {
    const result = await call("PUT", "/settings", { user: { id: USER, team_id: TEAM, role_name } });
    expect(result.passed).toBe(true);
    expect(visibleClientIds(result.req)).toBeNull();
  });
});

describe("people who are not an account owner", () => {
  it.each([
    ["a member who owns no client", { owns: [] }],
    ["a guest", { isGuest: true }],
    ["a deactivated member", { isActive: false }],
  ])("refuses %s", async (_name, world) => {
    setWorld(world);
    for (const path of ["/board", "/audit", `/board/${OWN}`]) {
      const result = await call("GET", path);
      expect(result.passed).toBe(false);
      expect(result.status).toBe(401);
    }
  });
});

describe("account owners", () => {
  it.each(ADMIN_ONLY.map(route => route.split(" ") as [string, string]))("cannot use %s %s", async (method, path) => {
    const result = await call(method, fill(path, OWN));
    expect(result.passed).toBe(false);
    expect(result.status).toBe(403);
  });

  const itemRoutes = routes.filter(({ method, path }) => {
    const rule = ruleFor(method, fill(path, OWN));
    return rule?.item && !rule.id;
  });

  it.each(itemRoutes.map(route => [route.method, route.path]))("limits %s %s to their own clients", async (method, path) => {
    const own = await call(method, fill(path, OWN));
    expect(own.passed).toBe(true);
    expect(visibleClientIds(own.req)).toEqual([OWN]);

    const other = await call(method, fill(path, OTHER));
    expect(other.passed).toBe(false);
    expect(other.status).toBe(404);

    expect((await call(method, fill(path, "not-an-id"))).passed).toBe(false);
  });

  it.each(["/counts", "/board", "/inbox", "/organizations", "/client-users", "/projects", "/approvals", "/change-requests", "/audit", "/audit/export", "/preview/users"])(
    "tells the list %s which clients to show",
    async path => {
      const result = await call("GET", path);
      expect(result.passed).toBe(true);
      expect(visibleClientIds(result.req)).toEqual([OWN]);
    }
  );

  it.each([
    ["POST", "/approvals", (id: unknown) => ({ body: { project_id: id } })],
    ["POST", "/share-links", (id: unknown) => ({ body: { contact_id: id } })],
    ["GET", "/share-links/recipients", (id: unknown) => ({ query: { client_id: id } })],
    ["POST", "/add-client", (id: unknown) => ({ body: { method: "existing_organization", organization_id: id } })],
  ])("checks the id sent with %s %s", async (method, path, request) => {
    expect((await call(method, path, request(OWN))).passed).toBe(true);
    for (const bad of [OTHER, undefined, [OWN, OTHER], { id: OWN }]) {
      const result = await call(method, path, request(bad));
      expect(result.passed).toBe(false);
      expect(result.status).toBe(404);
    }
  });

  it("cannot add a new client or hand a client over while adding a person", async () => {
    const add = (body: Record<string, unknown>) => call("POST", "/add-client", { body });
    expect((await add({ method: "new_organization", organization_id: OWN })).status).toBe(403);
    expect((await add({ method: "existing_organization", organization_id: OWN, account_owner_id: MEMBER })).status).toBe(403);
  });

  it("checks every project a person is given access to", async () => {
    const add = (project_ids: unknown) =>
      call("POST", "/add-client", { body: { method: "existing_organization", organization_id: OWN, project_ids } });
    const replace = (project_ids: unknown) => call("PUT", `/client-users/${OWN}/projects`, { body: { project_ids } });
    for (const send of [add, replace]) {
      expect((await send([OWN])).passed).toBe(true);
      expect((await send([])).passed).toBe(true);
      expect((await send([OWN, OTHER])).status).toBe(404);
      expect((await send([{ id: OWN }])).status).toBe(404);
    }
  });

  it("needs the project to be the client's before a change request becomes a task", async () => {
    await call("POST", `/change-requests/${OWN}/convert`);
    expect(String(query.mock.calls.at(-1)?.[0])).toMatch(/JOIN projects p ON p\.id = r\.project_id AND p\.client_id = r\.client_id/);
  });

  it("always looks an item up in the signed-in workspace and among their clients", async () => {
    await call("PUT", `/tasks/${OWN}`);
    expect(query.mock.calls.at(-1)?.[1]).toEqual([OWN, TEAM, [OWN]]);
  });

  it("does not match a path that is spelled differently", async () => {
    for (const path of ["/Board", "/board/../settings", "//board", `/board/${OWN}/extra`]) {
      expect((await call("GET", path)).passed).toBe(false);
    }
  });

  it("keeps the old v1 routes closed", async () => {
    for (const path of ["/clients", "/invoices", "/quotes", `/clients/${OWN}`]) {
      expect((await call("GET", "", { path })).passed).toBe(false);
    }
  });

  it("checks again before an answer with data goes out", async () => {
    const answer = { done: true, body: { internal_note: "For the next client" } };
    const settle = () => new Promise(resolve => setImmediate(resolve));

    const kept = await call("GET", `/projects/${OWN}/milestones`);
    kept.res.status(200).json(answer);
    await settle();
    expect(kept.sent.mock.calls).toEqual([[answer]]);

    const moved = await call("GET", `/projects/${OWN}/milestones`);
    setWorld({ ownedIds: [] });
    moved.res.status(200).json(answer);
    await settle();
    expect(moved.sent).toHaveBeenCalledTimes(1);
    expect(moved.sent.mock.calls[0][0]).toMatchObject({ done: false, body: { code: "NOT_FOUND" } });
    expect(moved.res.statusCode).toBe(404);

    setWorld();
    const unknown = await call("GET", `/projects/${OWN}/milestones`);
    query.mockImplementation(async () => { throw new Error("connection lost"); });
    unknown.res.status(200).json(answer);
    await settle();
    expect(unknown.sent.mock.calls[0][0]).toMatchObject({ done: false, body: null });
    expect(unknown.res.statusCode).toBe(500);
  });

  it("still confirms a delete, after which the item is gone", async () => {
    const result = await call("DELETE", `/milestones/${OWN}`);
    setWorld({ ownedIds: [] });
    result.res.status(200).json({ done: true, body: null, message: "Milestone deleted" });
    expect(result.sent).toHaveBeenCalledWith({ done: true, body: null, message: "Milestone deleted" });
    expect(result.res.statusCode).toBe(200);
  });

  it("refuses access when ownership cannot be checked", async () => {
    query.mockReset();
    query.mockRejectedValue(new Error("connection lost"));
    const result = await call("GET", "/board");
    expect(result.passed).toBe(false);
    expect(result.status).toBe(500);
  });
});

describe("a list that was reached around the gate", () => {
  it("refuses instead of showing every client", () => {
    expect(() => visibleClientIds({ user: { id: USER, team_id: TEAM, role_name: "Member" } } as any)).toThrow(
      expect.objectContaining({ status: 403 })
    );
  });
});

describe("conversations and notifications", () => {
  const scope: DiscussionScope = {
    isAdmin: false,
    isActiveMember: true,
    isGuest: false,
    teamId: TEAM,
    userId: USER,
    teamMemberId: MEMBER,
    kind: "member",
  };

  it("opens every thread of an own client, not only General", () => {
    const sql = buildThreadAccessSql(scope, []).replace(/\s+/g, " ");
    expect(sql).toMatch(/^\( \( c\.account_owner_id = \$1::uuid AND c\.deleted_at IS NULL \) OR/);
  });

  it("notifies the client's active, non-guest account owner", async () => {
    await getStaffRecipients(db as any, TEAM, OWN);
    const [sql, values] = query.mock.calls[0];
    expect(sql).toMatch(/COALESCE\(tm\.is_guest, FALSE\) IS FALSE/);
    expect(sql).toMatch(/c\.account_owner_id = tm\.id/);
    expect(values).toEqual([TEAM, OWN]);
  });
});
