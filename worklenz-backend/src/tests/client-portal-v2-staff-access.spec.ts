jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/email", () => ({ __esModule: true, sendEmail: jest.fn(), sendEmailEnhanced: jest.fn(), EmailRequest: jest.fn() }));
jest.mock("../cron_jobs/helpers", () => ({ __esModule: true, getClientPortalBaseUrl: () => "https://portal.test" }));
jest.mock("../shared/io", () => ({ __esModule: true, IO: { emit: jest.fn(), emitToRoom: jest.fn(), getInstance: () => null } }));

import { once } from "events";
import { AddressInfo } from "net";

import express from "express";

import db from "../config/db";
import { visibleClientIds } from "../controllers/client-portal/v2/portal-http";
import clientPortalStaffAccess from "../middlewares/client-portal-staff-access";
import portalAdminRouter from "../routes/apis/client-portal-v2-admin-router";
import { isPortalNonAdminAllowed } from "../routes/apis/clients-api-router";
import { buildThreadAccessSql, DiscussionScope } from "../services/client-portal-v2/discussion-access";
import { getStaffRecipients } from "../services/client-portal-v2/notify.service";
import { ACCOUNT_OWNER_RULES, PROJECT_MANAGER_RULES } from "../services/client-portal-v2/staff-access";
import { createQueryResult } from "./utils/db-mock";

const query = db.query as jest.Mock;

const TEAM = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const OWN = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";
const MANAGED = "66666666-6666-4666-8666-666666666666";
const CLIENT = "77777777-7777-4777-8777-777777777777";

/** Routes only a workspace Owner or Admin may use. A new route must be added here or to the rules. */
const ADMIN_ONLY = [
  "PUT /settings",
  "GET /overview",
  "GET /overview/layout",
  "PUT /overview/layout",
  "DELETE /overview/layout",
  "PUT /organizations/:organizationId/account-owner",
  "PUT /organizations/:organizationId/sections",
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
  /** Items in a project this member manages, and the project they are in. */
  manages?: Record<string, string>;
}

const setWorld = ({ owns = [OWN], isGuest = false, isActive = true, ownedIds = [OWN], manages = {} }: World = {}) => {
  query.mockReset();
  query.mockImplementation(async (sql: string, values: any[]) => {
    if (/FROM teams t\s+LEFT JOIN team_members/.test(sql)) {
      return createQueryResult([
        { team_member_id: MEMBER, is_active: isActive, is_guest: isGuest, is_owner: false, role_name: "Member", is_team_owner: false },
      ]);
    }
    if (/pal\.key = 'PROJECT_MANAGER'/.test(sql)) {
      return createQueryResult(manages[values[0]] ? [{ project_id: manages[values[0]], client_id: CLIENT }] : []);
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
  res.json = jest.fn(() => res);
  const next = jest.fn();
  await clientPortalStaffAccess(req, res, next);
  return { passed: next.mock.calls.length > 0, status: res.statusCode as number, req };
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
    ["POST", "/share-links", (id: unknown) => ({ body: { contact_id: id, include_link: false } })],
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

  it("cannot get a link that signs them in as a client, or anything about an invoice", async () => {
    const share = (body: Record<string, unknown>) => call("POST", "/share-links", { body: { contact_id: OWN, ...body } });
    for (const include_link of [undefined, null, true, "false"]) {
      expect((await share({ channel: "whatsapp", include_link })).status).toBe(403);
    }
    expect((await share({ channel: "copy" })).status).toBe(403);
    expect((await share({ include_link: false, target_type: "invoice", target_id: OWN })).status).toBe(403);
    expect((await share({ channel: "whatsapp", include_link: false, target_type: "approval", target_id: OWN })).passed).toBe(true);

    const recipients = (target_type: string) =>
      call("GET", "/share-links/recipients", { query: { client_id: OWN, target_type, target_id: OWN } });
    expect((await recipients("invoice")).status).toBe(403);
    expect((await recipients("approval")).passed).toBe(true);
  });

  it("cannot add a Client Admin, or somebody who can approve or sees billing", async () => {
    const add = (body: Record<string, unknown>) =>
      call("POST", "/add-client", { body: { method: "existing_organization", organization_id: OWN, ...body } });
    expect((await add({ role: "admin" })).status).toBe(403);
    expect((await add({ role: "member", sees_billing: true })).status).toBe(403);
    expect((await add({ role: "member", can_approve: true })).status).toBe(403);
    expect((await add({ role: "member", can_approve: false, sees_billing: false })).passed).toBe(true);
    expect((await add({ role: "viewer" })).passed).toBe(true);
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

  describe("while a request is being handled", () => {
    const row = { internal_note: "For the next client" };
    // Goes through Express, whose json() ends in send(). `meanwhile` happens after the gate let the request in.
    const request = async (method: string, path: string, meanwhile: () => void, handler?: express.RequestHandler) => {
      const app = express();
      app.use((req: any, _res, next) => {
        req.user = { id: USER, team_id: TEAM, role_name: "Member" };
        next();
      });
      app.use(clientPortalStaffAccess as never);
      app.use((req, res, next) => {
        meanwhile();
        if (handler) return handler(req, res, next);
        return res.status(method === "POST" ? 201 : 200).json({ done: true, body: row, message: null });
      });
      const server = app.listen(0, "127.0.0.1");
      try {
        await once(server, "listening");
        const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v2${path}`, { method });
        return { status: answer.status, type: answer.headers.get("content-type"), file: answer.headers.get("content-disposition"), text: await answer.text() };
      } finally {
        server.close();
      }
    };
    const milestones = `/projects/${OWN}/milestones`;
    const nothing = () => undefined;
    const moved = () => setWorld({ ownedIds: [] });
    const disconnected = () => {
      query.mockImplementation(async () => {
        throw new Error("connection lost");
      });
    };
    const csv: express.RequestHandler = (_req, res) => {
      res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": "attachment; filename=\"audit.csv\"" }).send("secret");
    };

    it("sends what was read while the item is still theirs, after one more check", async () => {
      let before = 0;
      const answer = await request("GET", milestones, () => { before = query.mock.calls.length; });
      expect(answer).toMatchObject({ status: 200, type: "application/json; charset=utf-8" });
      expect(JSON.parse(answer.text).body).toEqual(row);
      expect(query.mock.calls.length).toBe(before * 2);
    });

    it("withholds what was read when the item moved, or when that cannot be checked", async () => {
      const refused = await request("GET", milestones, moved);
      expect(refused.status).toBe(404);
      expect(JSON.parse(refused.text)).toMatchObject({ done: false, body: { code: "NOT_FOUND" } });

      setWorld();
      const unknown = await request("GET", milestones, disconnected);
      expect(unknown.status).toBe(500);
      expect(JSON.parse(unknown.text)).toMatchObject({ done: false, body: null });
    });

    it.each([["the item moved", moved], ["access cannot be checked", disconnected]])(
      "still reports a finished change as done when %s, so it is not sent twice",
      async (_label, meanwhile) => {
        const answer = await request("POST", `/projects/${OWN}/updates`, meanwhile);
        expect(answer.status).toBe(201);
        expect(JSON.parse(answer.text)).toMatchObject({ done: true, body: null });
      }
    );

    it("withholds a list when one of its clients was handed over, also when they still own another", async () => {
      setWorld({ owns: [OWN, OTHER] });
      expect((await request("GET", "/audit", nothing)).status).toBe(200);
      const answer = await request("GET", "/audit", () => setWorld({ owns: [OTHER] }));
      expect(answer.status).toBe(404);
      expect(answer.text).not.toContain("next client");
    });

    it("checks a CSV export as well", async () => {
      expect(await request("GET", "/audit/export", nothing, csv)).toMatchObject({ status: 200, type: "text/csv; charset=utf-8", text: "secret" });
      const refused = await request("GET", "/audit/export", () => setWorld({ owns: [] }), csv);
      expect(refused).toMatchObject({ status: 404, type: "application/json; charset=utf-8", file: null });
      expect(refused.text).not.toContain("secret");
    });

    it("passes on a delete and an error without checking", async () => {
      const deleted: express.RequestHandler = (_req, res) => { res.json({ done: true, body: null, message: "Milestone deleted" }); };
      const failed: express.RequestHandler = (_req, res) => { res.status(409).json({ done: false, body: { code: "CONFLICT" } }); };
      expect(JSON.parse((await request("DELETE", `/milestones/${OWN}`, moved, deleted)).text).message).toBe("Milestone deleted");
      setWorld();
      expect((await request("PUT", `/milestones/${OWN}`, moved, failed)).status).toBe(409);
    });
  });

  it("refuses access when ownership cannot be checked", async () => {
    query.mockReset();
    query.mockRejectedValue(new Error("connection lost"));
    const result = await call("GET", "/board");
    expect(result.passed).toBe(false);
    expect(result.status).toBe(500);
  });
});

describe("project managers", () => {
  const manager: World = { owns: [], manages: { [MANAGED]: MANAGED } };
  const SWITCHES: Array<[string, string, Record<string, unknown>]> = [
    ["PUT", "/projects/:id/portal", { enabled: true }],
    ["PUT", "/tasks/:id", { visibility: "client" }],
    ["PUT", "/milestones/:id", { visibility: "client" }],
    ["PUT", "/files/:id", { visibility: "internal" }],
  ];
  const LISTS = ["/projects/:id", "/projects/:id/tasks", "/projects/:id/milestones", "/projects/:id/files"];
  beforeEach(() => setWorld(manager));

  it("can use the visibility switches and their lists, and no other route", async () => {
    const passed: string[] = [];
    for (const { method, path } of routes) {
      const example = fill(path, MANAGED);
      if (!isPortalNonAdminAllowed(method, `/v2${example}`) && (await call(method, example)).passed) {
        passed.push(`${method} ${path.replace(/:[A-Za-z]+/g, ":id")}`);
      }
    }
    expect(passed.sort()).toEqual([...LISTS.map(path => `GET ${path}`), ...SWITCHES.map(([method, path]) => `${method} ${path}`)].sort());
    expect(PROJECT_MANAGER_RULES).toHaveLength(passed.length);
  });

  it.each(SWITCHES)("can only switch the visibility with %s %s", async (method, path, body) => {
    const own = await call(method, fill(path, MANAGED), { body });
    expect(own.passed).toBe(true);
    // The client and project are what the write checks again once it holds the project.
    expect(visibleClientIds(own.req)).toEqual([CLIENT]);
    expect(own.req.portalManagedProjectId).toBe(MANAGED);

    const more = await call(method, fill(path, MANAGED), { body: { ...body, client_title: "New wording" } });
    expect([more.passed, more.status]).toEqual([false, 403]);
    expect((await call(method, fill(path, OTHER), { body })).passed).toBe(false);
  });

  it.each([["a guest", { isGuest: true }], ["a deactivated member", { isActive: false }]])("refuses %s", async (_name, world) => {
    setWorld({ ...manager, ...world });
    expect((await call("GET", `/projects/${MANAGED}`)).passed).toBe(false);
  });

  it("works next to being the account owner of another client", async () => {
    setWorld({ ...manager, owns: [OWN] });
    const managed = await call("PUT", `/tasks/${MANAGED}`, { body: { visibility: "client" } });
    expect(managed.req.portalManagedProjectId).toBe(MANAGED);
    const own = await call("PUT", `/tasks/${OWN}`, { body: { client_title: "New wording" } });
    expect(own.passed).toBe(true);
    expect(own.req.portalManagedProjectId).toBeUndefined();
    expect((await call("PUT", `/tasks/${OTHER}`, { body: { visibility: "client" } })).status).toBe(404);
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
