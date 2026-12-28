import rateLimit from "express-rate-limit";
import type { ClientSubjectRequest } from "./client-subject-middleware";

/**
 * POST /invoices/:id/pay: 10 submissions per hour per client user, over all their invoices. Each one alerts
 * every workspace Owner and Admin. Must run after `requireClientSubject`.
 */
export const clientPaymentDetailsLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    done: false,
    body: { code: "RATE_LIMITED" },
    message: "Too many payment submissions in the last hour. Please try again later.",
  },
  keyGenerator: req => (req as ClientSubjectRequest).clientSubject?.contactId || req.ip || "unknown",
});
