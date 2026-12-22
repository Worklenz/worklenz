/**
 * S3a access parity: checkTimeLogAccess (the grid's per-cell check) must allow and deny exactly like the
 * verifyTaskAccess middleware does on a write, and must never switch users.active_team.
 *
 * The decision leaves (project role permission, assignee scope, project access) are modelled from the
 * scenario's role data; the orchestration under test, which session each leaf is evaluated against, is
 * the real code in both paths. The fake database holds users.active_team and applies the middleware's
 * switch statement, so a write by either path is observable.
 */
import { IPassportSession } from "../interfaces/passport-session";

const TEAM_A = "00000000-0000-4000-8000-00000000000a"; // the session's active team
const TEAM_B = "00000000-0000-4000-8000-00000000000b"; // the task's team
const USER = "00000000-0000-4000-8000-000000000001";
const TASK = "00000000-0000-4000-8000-000000000002";
const PROJECT = "00000000-0000-4000-8000-000000000003";

interface Membership {
  owner: boolean;
  admin_role: boolean;
  name: string;
  is_guest: boolean;
}

const world = {
  activeTeam: TEAM_A as string,
  /** The user's membership in the task's team (team B), or null when not a member. */
  membershipB: null as Membership | null,
  viewProject: true,
  projectAccessInB: true,
  assigned: false,
  statements: [] as string[],
};

jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      const text = String(sql).replace(/\s+/g, " ").trim();
      world.statements.push(text);
      if (text.startsWith("SELECT t.project_id")) {
        return { rowCount: 1, rows: [{ project_id: PROJECT, project_team_id: TEAM_B }] };
      }
      if (text.includes("FROM team_members tm INNER JOIN roles r")) {
        return world.membershipB
          ? { rowCount: 1, rows: [{ id: "tm-b", ...world.membershipB }] }
          : { rowCount: 0, rows: [] };
      }
      if (text.startsWith("WITH switched AS")) {
        world.activeTeam = params[0] as string;
        return { rowCount: 1, rows: [{ id: USER }] };
      }
      return { rowCount: 0, rows: [] };
    }),
  },
}));

jest.mock("../shared/project-role-permissions", () => ({
  checkProjectRolePermission: jest.fn(async () => ({ allowed: world.viewProject })),
  checkTaskRolePermission: jest.fn(),
}));

jest.mock("../middlewares/verify-project-access", () => ({
  userHasProjectAccessInTeam: jest.fn(async () => world.projectAccessInB),
}));

// Assignee scope: owners, admins and guests are exempt; everyone else must be assigned to the task.
jest.mock("../shared/assignee-task-scope", () => {
  const actual = jest.requireActual("../shared/assignee-task-scope");
  const visible = (session?: IPassportSession) =>
    Boolean(session?.owner || session?.is_admin || session?.is_guest || world.assigned);
  return {
    ...actual,
    canUserAccessTaskDetail: jest.fn(async (_u: string, _t: string, session?: IPassportSession) => visible(session)),
    canUserEditTask: jest.fn(async (_u: string, _t: string, session?: IPassportSession) => visible(session)),
  };
});

import verifyTaskAccess from "../middlewares/verify-task-access";
import { checkTimeLogAccess } from "../services/task-work-log-checks.service";

const session = (over: Partial<IPassportSession> = {}): IPassportSession =>
  ({
    id: USER,
    team_id: TEAM_A,
    team_member_id: "tm-a",
    owner: false,
    is_admin: false,
    role_name: "Member",
    is_guest: false,
    ...over,
  }) as IPassportSession;

const runMiddleware = async (user: IPassportSession): Promise<boolean> => {
  const req = { user, params: { id: TASK }, query: {}, body: {}, method: "PUT" } as never;
  const res = { status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() } as never;
  const next = jest.fn();
  await verifyTaskAccess("params", "id")(req, res, next);
  return next.mock.calls.length > 0;
};

interface Scenario {
  name: string;
  membershipB: Membership | null;
  assigned: boolean;
  viewProject?: boolean;
  projectAccessInB?: boolean;
  /** The caller's role in the ACTIVE team (A), to prove the task's team role is what counts. */
  activeRole?: Partial<IPassportSession>;
  expected: boolean;
}

const owner: Membership = { owner: true, admin_role: true, name: "Owner", is_guest: false };
const admin: Membership = { owner: false, admin_role: true, name: "Admin", is_guest: false };
const lead: Membership = { owner: false, admin_role: true, name: "Team Lead", is_guest: false };
const member: Membership = { owner: false, admin_role: false, name: "Member", is_guest: false };
const guest: Membership = { owner: false, admin_role: false, name: "Member", is_guest: true };

const scenarios: Scenario[] = [
  { name: "owner of the task's team", membershipB: owner, assigned: false, expected: true },
  { name: "admin of the task's team", membershipB: admin, assigned: false, expected: true },
  { name: "team lead of the task's team, unassigned", membershipB: lead, assigned: false, expected: false },
  { name: "team lead of the task's team, assigned", membershipB: lead, assigned: true, expected: true },
  { name: "member, unassigned (assignee scope)", membershipB: member, assigned: false, expected: false },
  { name: "member, assigned (assignee scope)", membershipB: member, assigned: true, expected: true },
  { name: "guest of the task's team", membershipB: guest, assigned: false, expected: true },
  { name: "not a member of the task's team", membershipB: null, assigned: false, expected: false },
  { name: "member without VIEW_PROJECT", membershipB: member, assigned: true, viewProject: false, expected: false },
  { name: "member without project access in the task's team", membershipB: member, assigned: true, projectAccessInB: false, expected: false },
  {
    name: "owner of the ACTIVE team but unassigned member of the task's team",
    membershipB: member,
    assigned: false,
    activeRole: { owner: true, is_admin: true, role_name: "Owner" },
    expected: false,
  },
  {
    name: "member of the ACTIVE team but owner of the task's team",
    membershipB: owner,
    assigned: false,
    activeRole: { owner: false, is_admin: false, role_name: "Member" },
    expected: true,
  },
];

describe("S3a access parity: checkTimeLogAccess vs verifyTaskAccess", () => {
  const rows: Array<{ scenario: string; middleware: string; service: string; activeTeamAfterService: string }> = [];

  afterAll(() => {
    // eslint-disable-next-line no-console
    console.table(rows);
  });

  it.each(scenarios)("$name", async scenario => {
    const setWorld = () => {
      world.activeTeam = TEAM_A;
      world.membershipB = scenario.membershipB;
      world.assigned = scenario.assigned;
      world.viewProject = scenario.viewProject ?? true;
      world.projectAccessInB = scenario.projectAccessInB ?? true;
      world.statements = [];
    };
    const user = () => session(scenario.activeRole ?? {});

    // The service first: it must leave users.active_team alone and issue no write.
    setWorld();
    const service = await checkTimeLogAccess(user(), TASK);
    const activeTeamAfterService = world.activeTeam;
    const serviceStatements = [...world.statements];

    // Then the middleware on a fresh world.
    setWorld();
    const middleware = await runMiddleware(user());
    const activeTeamAfterMiddleware = world.activeTeam;

    rows.push({
      scenario: scenario.name,
      middleware: middleware ? "allow" : "deny",
      service: service.allowed ? "allow" : "deny",
      activeTeamAfterService: activeTeamAfterService === TEAM_A ? "unchanged" : "CHANGED",
    });

    expect(service.allowed).toBe(scenario.expected);
    expect(middleware).toBe(scenario.expected);
    expect(service.allowed).toBe(middleware);

    // users.active_team is never touched by the service.
    expect(activeTeamAfterService).toBe(TEAM_A);
    expect(serviceStatements.some(s => /\bUPDATE\s+users\b|active_team/i.test(s))).toBe(false);

    // Sensitivity: whenever the middleware allows a cross-team write it does switch the team,
    // so the "unchanged" assertion above is not vacuous.
    if (middleware) expect(activeTeamAfterMiddleware).toBe(TEAM_B);
    else expect(activeTeamAfterMiddleware).toBe(TEAM_A);

    if (service.allowed) {
      expect(service.teamId).toBe(TEAM_B);
      expect(service.user.team_id).toBe(TEAM_B);
    }
  });

  it("denies a task that does not exist, like the middleware (TASK_NOT_FOUND)", async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const db = require("../config/db").default;
    db.query.mockImplementationOnce(async () => ({ rowCount: 0, rows: [] }));
    const service = await checkTimeLogAccess(session(), TASK);
    expect(service.allowed).toBe(false);
    if (!service.allowed) expect(service.code).toBe("TASK_NOT_FOUND");
  });

  it("denies when there is no signed-in user", async () => {
    const service = await checkTimeLogAccess(undefined, TASK);
    expect(service.allowed).toBe(false);
  });
});
