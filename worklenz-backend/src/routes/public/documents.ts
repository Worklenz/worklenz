import express from "express";

import PublicDocumentsController from "../../controllers/public-documents-controller";
import { publicDocumentReadLimiter, publicDocumentWriteLimiter } from "../../middlewares/public-document-rate-limiter";
import safeControllerFunction from "../../shared/safe-controller-function";

/** Documents shared by link. No session is used: the token in the path is the only authority. */
const publicDocumentsRouter = express.Router();

publicDocumentsRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  next();
});
publicDocumentsRouter.get("/:token", publicDocumentReadLimiter, safeControllerFunction(PublicDocumentsController.get));
publicDocumentsRouter.put("/:token", publicDocumentWriteLimiter, safeControllerFunction(PublicDocumentsController.update));

export default publicDocumentsRouter;
