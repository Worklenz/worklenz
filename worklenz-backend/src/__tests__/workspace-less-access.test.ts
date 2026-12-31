import { isWorkspaceLessAllowedPath } from "../shared/workspace-less-access";

describe("isWorkspaceLessAllowedPath", () => {
  it.each([
    ["GET", "/settings/setup"],
    ["POST", "/onboarding/account-setup"],
    ["POST", "/onboarding/accept-invitation"],
    ["GET", "/project-templates/worklenz-templates/abc"],
    ["PUT", "/timezones"],
    ["GET", "/team-members/invitation-link/validate/tok"],
    ["POST", "/team-members/invitation-link/accept/tok"],
    ["GET", "/project-members/invitation-link/validate/tok"],
    ["POST", "/project-members/invitation-link/accept/tok"],
  ])("allows %s %s", (method, path) => {
    expect(isWorkspaceLessAllowedPath(path, method)).toBe(true);
  });

  it.each([
    ["GET", "/projects"],
    ["PUT", "/settings/profile"],
    ["DELETE", "/timezones"],
    ["POST", "/team-members/invitation-link"],
    ["PUT", "/team-members/invitation-link/revoke"],
    ["GET", "/team-members/invitation-link/status"],
    ["GET", "/team-members"],
    ["GET", "/settings/setup-other"],
  ])("blocks %s %s", (method, path) => {
    expect(isWorkspaceLessAllowedPath(path, method)).toBe(false);
  });
});
