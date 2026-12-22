import { buildProjectAccess } from "../shared/project-access";
import { canManageSharedRoadmapLayout } from "../shared/roadmap-layouts";
import { TEAM_ROLE_NAMES } from "../shared/team-permissions";

const access = (over: Partial<Parameters<typeof buildProjectAccess>[0]>) =>
  buildProjectAccess({
    teamRole: TEAM_ROLE_NAMES.MEMBER,
    isGuest: false,
    isActive: true,
    accessLevel: "MEMBER",
    financeAccess: false,
    canCreateProjectsFromTemplates: false,
    isProjectMember: true,
    ...over,
  });

describe("canManageSharedRoadmapLayout", () => {
  it("allows team owners and admins", () => {
    expect(canManageSharedRoadmapLayout(access({ teamRole: TEAM_ROLE_NAMES.OWNER }))).toBe(true);
    expect(canManageSharedRoadmapLayout(access({ teamRole: TEAM_ROLE_NAMES.ADMIN }))).toBe(true);
  });

  it("allows a project manager", () => {
    expect(canManageSharedRoadmapLayout(access({ accessLevel: "PROJECT_MANAGER" }))).toBe(true);
  });

  it("denies plain members and team leads", () => {
    expect(canManageSharedRoadmapLayout(access({}))).toBe(false);
    expect(canManageSharedRoadmapLayout(access({ teamRole: TEAM_ROLE_NAMES.TEAM_LEAD }))).toBe(false);
  });

  it("denies guests, even with a project-manager access level", () => {
    expect(canManageSharedRoadmapLayout(access({ isGuest: true, accessLevel: "PROJECT_MANAGER" }))).toBe(false);
  });
});
