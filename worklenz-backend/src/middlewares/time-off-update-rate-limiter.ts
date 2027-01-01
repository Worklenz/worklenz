import rateLimit from "express-rate-limit";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";

// Every successful edit is pushed to each Owner/Admin and makes their clients refetch, so one
// user cannot be allowed to repeat it without limit. Creating has its own cap in the controller.
export const timeOffUpdateRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => (req as IWorkLenzRequest).user?.id || req.ip || "unknown",
  message: { done: false, body: null, message: "Too many time-off changes. Try again later." },
});
