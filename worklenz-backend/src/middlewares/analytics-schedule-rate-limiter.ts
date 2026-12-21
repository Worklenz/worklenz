import rateLimit from "express-rate-limit";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";

/**
 * Dedicated limiter for analytics schedule create/update routes.
 * Caps sit well above normal UI use while blocking burst enqueue abuse
 * that would otherwise rely only on the global apiLimiter.
 */
export const analyticsScheduleWriteRateLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => (req as IWorkLenzRequest).user?.id || req.ip || "unknown",
  message: {
    done: false,
    body: null,
    message: "Too many schedule changes. Please try again shortly.",
  },
});
