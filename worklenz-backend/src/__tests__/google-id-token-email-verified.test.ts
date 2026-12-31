jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("axios");
jest.mock("../shared/signup-email-domain-policy", () => ({ isSignupEmailDomainBlocked: jest.fn(async () => false) }));

import axios from "axios";
import db from "../config/db";
import AuthController from "../controllers/auth-controller";
import strategy from "../passport/passport-strategies/passport-google-mobile";

const query = db.query as jest.Mock;
const answerFromGoogle = (emailVerified: unknown) =>
  (axios.get as jest.Mock).mockResolvedValue({
    data: {
      sub: "g-1", email: "jane@example.com", name: "Jane", email_verified: emailVerified,
      aud: "client", iss: "accounts.google.com", exp: Date.now() / 1000 + 60,
    },
  });

/** Both ways a mobile or desktop app signs in with a Google ID token; resolves to whether it was let in. */
const strategySignIn = async () => {
  const done = jest.fn();
  await strategy._verify({ body: { idToken: "t" }, headers: {} }, done);
  return Boolean(done.mock.calls[0][1]);
};
const controllerSignIn = async () => {
  const res: any = { status: jest.fn(() => res), send: jest.fn(() => res) };
  const login = jest.fn();
  await AuthController.googleMobileAuth({ body: { idToken: "t" }, headers: {}, login } as any, res);
  return login.mock.calls.length > 0;
};

const previousClientId = process.env.GOOGLE_CLIENT_ID;
beforeEach(() => {
  process.env.GOOGLE_CLIENT_ID = "client";
  query.mockReset();
  query.mockResolvedValue({ rowCount: 1, rows: [{ id: "u-1", google_id: "g-1" }] });
});
afterAll(() => {
  if (previousClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
  else process.env.GOOGLE_CLIENT_ID = previousClientId;
});

// Google's tokeninfo endpoint sends this claim as a string.
describe.each([["strategy", strategySignIn], ["controller", controllerSignIn]])("Google ID token sign-in (%s)", (_name, signIn) => {
  it.each(["false", false, undefined, ""])("refuses an email Google reports as %p, before touching accounts", async value => {
    answerFromGoogle(value);
    expect(await signIn()).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });

  it.each(["true", true])("accepts an email Google reports as %p", async value => {
    answerFromGoogle(value);
    expect(await signIn()).toBe(true);
  });
});

describe.each([["strategy", strategySignIn], ["controller", controllerSignIn]])("Google sign-in when linking fails (%s)", (_name, signIn) => {
  it.each([[true, false], [false, true]])("account needing a reset: %p, signed in: %p", async (needs_reset, signedIn) => {
    answerFromGoogle("true");
    query.mockReset();
    query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "u-1", google_id: null }] })
      .mockRejectedValueOnce(new Error("deadlock"))
      .mockResolvedValueOnce({ rows: [{ needs_reset }] })
      .mockResolvedValue({ rows: [] });
    expect(await signIn()).toBe(signedIn);
  });
});
