import { canViewAllTeamProjects } from "../shared/team-permissions";

describe("canViewAllTeamProjects", () => {
  it("lets owners, admins and team leads see every team project", () => {
    expect(canViewAllTeamProjects({ owner: true } as any)).toBe(true);
    expect(canViewAllTeamProjects({ is_admin: true, role_name: "Admin" } as any)).toBe(true);
    expect(canViewAllTeamProjects({ role_name: "Team Lead" } as any)).toBe(true);
  });

  it("limits members and anonymous sessions to their own projects", () => {
    expect(canViewAllTeamProjects({ role_name: "Member" } as any)).toBe(false);
    expect(canViewAllTeamProjects({} as any)).toBe(false);
    expect(canViewAllTeamProjects(undefined)).toBe(false);
  });
});
