import rateLimit from "express-rate-limit";

import { IWorkLenzRequest } from "../interfaces/worklenz-request";

export const UPGRADE_REQUESTS_PER_HOUR = 5;

/** Each request notifies the organization owner, so it is limited per member rather than per IP. */
const upgradeRequestRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: UPGRADE_REQUESTS_PER_HOUR,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    done: false,
    body: { code: "TOO_MANY_REQUESTS" },
    message: "Too many upgrade requests. Please try again later.",
  },
  keyGenerator: req => (req as IWorkLenzRequest).user?.id || req.ip || "unknown",
});

export default upgradeRequestRateLimiter;
