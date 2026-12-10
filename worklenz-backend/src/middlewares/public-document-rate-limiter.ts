import rateLimit from "express-rate-limit";

const limited = (max: number) =>
  rateLimit({
    windowMs: 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      done: false,
      body: null,
      message: "Too many requests. Please slow down and try again shortly.",
    },
  });

/** Anonymous traffic, keyed by IP. Autosave writes about once a second at most. */
export const publicDocumentReadLimiter = limited(120);
export const publicDocumentWriteLimiter = limited(90);
