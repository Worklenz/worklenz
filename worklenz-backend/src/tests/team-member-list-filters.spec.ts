import { buildTeamMemberListFilters } from "../shared/team-member-list-filters";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

const build = (query: Record<string, unknown>, paramStart = 2) =>
  buildTeamMemberListFilters(query, "ROLE_LEVEL", paramStart);

describe("buildTeamMemberListFilters", () => {
  it("adds nothing when no filter is given", () => {
    expect(build({})).toEqual({ sql: "", params: [] });
  });

  it("filters by department ids and unassigned together", () => {
    const { sql, params } = build({ department: `${ID_A},${ID_B},unassigned` });

    expect(sql).toBe(
      " AND (team_members.department_id = ANY($2::UUID[]) OR team_members.department_id IS NULL)",
    );
    expect(params).toEqual([[ID_A, ID_B]]);
  });

  it("filters by unassigned alone without a placeholder", () => {
    expect(build({ practice: "unassigned" })).toEqual({
      sql: " AND (team_members.practice_id IS NULL)",
      params: [],
    });
  });

  it("numbers placeholders from the first free one", () => {
    const { sql, params } = build({ department: ID_A, practice: ID_B, access: "admin,member" }, 6);

    expect(sql).toContain("team_members.department_id = ANY($6::UUID[])");
    expect(sql).toContain("team_members.practice_id = ANY($7::UUID[])");
    expect(sql).toContain("ROLE_LEVEL = ANY($8::INT[])");
    expect(params).toEqual([[ID_A], [ID_B], [2, 4]]);
  });

  it("combines several statuses with OR", () => {
    const { sql } = build({ status: "pending,deactivated" });

    expect(sql).toContain("email_invitations");
    expect(sql).toContain(" OR team_members.active IS FALSE)");
  });

  it("ignores names of inherited object properties", () => {
    expect(
      build({ access: "toString,constructor", status: "toString,__proto__" }),
    ).toEqual({ sql: "", params: [] });
  });

  it("ignores unknown and non-string values", () => {
    expect(
      build({
        department: "1; DROP TABLE teams",
        practice: [ID_A],
        access: "superuser",
        status: "whatever",
      }),
    ).toEqual({ sql: "", params: [] });
  });
});
