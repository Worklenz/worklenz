jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("axios");
jest.mock("../services/plan-downgrade-service", () => ({ reevaluateDowngradeAfterInvitedSignup: jest.fn() }));
jest.mock("../shared/signup-email-domain-policy", () => ({ isSignupEmailDomainBlocked: jest.fn(async () => false) }));

import axios from "axios";
import db from "../config/db";
import strategy from "../passport/passport-strategies/passport-google-mobile";
import { reevaluateDowngradeAfterInvitedSignup } from "../services/plan-downgrade-service";

const query = db.query as jest.Mock;
const signUp = async (emailVerified: unknown) => {
  (axios.get as jest.Mock).mockResolvedValue({
    data: {
      sub: "g-1", email: "Jane@acme.com", name: "Jane", email_verified: emailVerified,
      aud: "client", iss: "accounts.google.com", exp: Date.now() / 1000 + 60,
    },
  });
  const done = jest.fn();
  await strategy._verify({ body: { idToken: "t", isSignUp: true, team_name: "Acme" }, headers: {} }, done);
  return done;
};

beforeEach(() => {
  process.env.GOOGLE_CLIENT_ID = "client";
  query.mockReset();
});

describe("Google sign-in with an ID token", () => {
  it.each(["false", false, undefined, ""])("refuses an address Google reports as %p", async value => {
    const done = await signUp(value);
    expect(done).toHaveBeenCalledWith(null, false, { message: "Email not verified" });
    expect(query).not.toHaveBeenCalled();
  });

  it.each(["true", true])("registers when Google reports %p and re-checks the seats of joined teams", async value => {
    query.mockResolvedValueOnce({ rowCount: 0, rows: [] }).mockResolvedValueOnce({ rows: [{ user: { id: "u-1" } }] });
    const done = await signUp(value);
    expect(done).toHaveBeenCalledWith(null, { id: "u-1" }, expect.anything());
    expect(reevaluateDowngradeAfterInvitedSignup).toHaveBeenCalledWith("u-1");
  });
});
