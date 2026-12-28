import rateLimit from "express-rate-limit";

/** POST /secure/verify-email: stops token guessing. 20 attempts per 15 minutes per IP. */
export const verifyEmailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => req.ip || "unknown",
});

/** POST /secure/resend-verification: stops email flooding. 3 per 15 minutes per user. */
export const resendVerificationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    done: false,
    body: null,
    message: "Too many verification emails requested. Please try again in 15 minutes.",
  },
  keyGenerator: req => (req as { user?: { id?: string } }).user?.id || req.ip || "unknown",
});
