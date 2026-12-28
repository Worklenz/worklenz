import { PassportStatic } from "passport";

import { deserialize } from "./deserialize";
import { serialize } from "./serialize";

import GoogleLogin from "./passport-strategies/passport-google";
import GoogleMobileLogin from "./passport-strategies/passport-google-mobile";
import AppleMobileLogin from "./passport-strategies/passport-apple-mobile";
import AppleWebLogin from "./passport-strategies/passport-apple-web";
import LocalLogin from "./passport-strategies/passport-local-login";
import LocalSignup from "./passport-strategies/passport-local-signup";

/**
 * Use any passport middleware before the serialize and deserialize
 * @param {Passport} passport
 */
export default (passport: PassportStatic) => {
  passport.use("local-login", LocalLogin);
  passport.use("local-signup", LocalSignup);
  if (GoogleLogin) {
    passport.use(GoogleLogin);
  }
  passport.use("google-mobile", GoogleMobileLogin as any);
  passport.use("apple-mobile", AppleMobileLogin as any);

  // Only register Apple Web strategy if it's configured
  if (AppleWebLogin) {
    passport.use("apple", AppleWebLogin);
  }

  passport.serializeUser(serialize);
  // Passport treats arity-3 as (req, id, done). Our deserialize also accepts an
  // optional teamId for MCP, so register a 2-arg wrapper for session restore.
  passport.deserializeUser((user, done) => {
    void deserialize(user as { id: string | null; access_epoch?: number }, done);
  });
};
