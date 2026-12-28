import { isInviteFirstSignupEnabled, isLazyWorkspaceSignupEnabled, withRegistrationContext } from "../shared/registration-context";

const originalInviteFirst = process.env.INVITE_FIRST_SIGNUP;
const originalLazy = process.env.LAZY_WORKSPACE_SIGNUP;
const originalVerification = process.env.EMAIL_VERIFICATION_ENABLED;
const originalMode = process.env.WORKLENZ_DEPLOYMENT_MODE;

const restore = (key: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

beforeEach(() => {
  delete process.env.EMAIL_VERIFICATION_ENABLED;
});

afterEach(() => {
  restore("EMAIL_VERIFICATION_ENABLED", originalVerification);
  restore("INVITE_FIRST_SIGNUP", originalInviteFirst);
  restore("LAZY_WORKSPACE_SIGNUP", originalLazy);
  restore("WORKLENZ_DEPLOYMENT_MODE", originalMode);
});

describe("isInviteFirstSignupEnabled", () => {
  it.each([undefined, "", "false", "0", "yes"])("is off for %p", value => {
    restore("INVITE_FIRST_SIGNUP", value);
    expect(isInviteFirstSignupEnabled()).toBe(false);
  });

  it.each(["true", " TRUE "])("is on for %p", value => {
    process.env.INVITE_FIRST_SIGNUP = value;
    expect(isInviteFirstSignupEnabled()).toBe(true);
  });
});

describe("isLazyWorkspaceSignupEnabled", () => {
  it("requires invite-first signup as well", () => {
    delete process.env.INVITE_FIRST_SIGNUP;
    process.env.LAZY_WORKSPACE_SIGNUP = "true";
    expect(isLazyWorkspaceSignupEnabled()).toBe(false);

    process.env.INVITE_FIRST_SIGNUP = "true";
    expect(isLazyWorkspaceSignupEnabled()).toBe(true);
  });

  it("is off by default", () => {
    process.env.INVITE_FIRST_SIGNUP = "true";
    delete process.env.LAZY_WORKSPACE_SIGNUP;
    expect(isLazyWorkspaceSignupEnabled()).toBe(false);
  });
});

describe("withRegistrationContext", () => {
  it("adds the flag and deployment mode without dropping body fields", () => {
    process.env.INVITE_FIRST_SIGNUP = "true";
    process.env.LAZY_WORKSPACE_SIGNUP = "true";
    process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
    expect(withRegistrationContext({ email: "a@b.com" })).toEqual({
      email: "a@b.com",
      invite_first: "true",
      lazy_workspace: "true",
      email_verification: "false",
      deployment_mode: "cloud",
    });
  });

  it("marks signups made while email verification is on", () => {
    process.env.EMAIL_VERIFICATION_ENABLED = "true";
    expect(withRegistrationContext({ email_verification: "false" }).email_verification).toBe("true");
  });

  it("defaults to legacy signup on self-hosted installs", () => {
    delete process.env.INVITE_FIRST_SIGNUP;
    delete process.env.WORKLENZ_DEPLOYMENT_MODE;
    expect(withRegistrationContext({})).toEqual({ invite_first: "false", lazy_workspace: "false", email_verification: "false", deployment_mode: "self_hosted" });
  });

  it("cannot be overridden by client-supplied body keys", () => {
    delete process.env.INVITE_FIRST_SIGNUP;
    process.env.WORKLENZ_DEPLOYMENT_MODE = "self_hosted";
    expect(withRegistrationContext({ invite_first: "true", lazy_workspace: "true", deployment_mode: "cloud" })).toEqual({
      invite_first: "false",
      lazy_workspace: "false",
      email_verification: "false",
      deployment_mode: "self_hosted",
    });
  });
});
