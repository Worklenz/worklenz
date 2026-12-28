import express from "express";

import ProjectDocumentVersionsController from "../../controllers/project-document-versions-controller";
import ProjectDocumentsController from "../../controllers/project-documents-controller";
import { requireFeature } from "../../shared/entitlements/gates";
import { documentPageAccess } from "../../middlewares/document-page-access";
import { attachTaskProject } from "../../middlewares/project-document-access";
import { documentFavoriteRateLimiter } from "../../middlewares/project-document-favorite-rate-limiter";
import requireProjectPermission from "../../middlewares/validators/require-project-permission";
import verifyProjectAccess from "../../middlewares/verify-project-access";
import { ServerResponse } from "../../models/server-response";
import safeControllerFunction from "../../shared/safe-controller-function";
import { isValidUuid } from "../../shared/validation-helpers";

const projectDocumentsApiRouter = express.Router();
projectDocumentsApiRouter.use(requireFeature("project_docs"));
const docsPermission = requireProjectPermission("docs");

projectDocumentsApiRouter.get(
  "/search",
  verifyProjectAccess("query", "project_id"),
  docsPermission,
  safeControllerFunction(ProjectDocumentsController.search)
);
projectDocumentsApiRouter.get(
  "/task-backlinks/:taskId",
  attachTaskProject,
  verifyProjectAccess("query", "project_id"),
  docsPermission,
  safeControllerFunction(ProjectDocumentsController.taskBacklinks)
);
projectDocumentsApiRouter.get(
  "/",
  verifyProjectAccess("query", "project_id"),
  docsPermission,
  safeControllerFunction(ProjectDocumentsController.list)
);
projectDocumentsApiRouter.post(
  "/",
  verifyProjectAccess("body", "project_id"),
  docsPermission,
  safeControllerFunction(ProjectDocumentsController.create)
);
projectDocumentsApiRouter.put(
  "/reorder",
  verifyProjectAccess("body", "project_id"),
  docsPermission,
  safeControllerFunction(ProjectDocumentsController.reorder)
);
projectDocumentsApiRouter.get(
  "/favorites",
  (req, res, next) => {
    const projectId = req.query.project_id;
    if (typeof projectId !== "string" || !isValidUuid(projectId)) {
      return res.status(400).send(new ServerResponse(false, null, "Invalid project id"));
    }
    return next();
  },
  verifyProjectAccess("query", "project_id"),
  docsPermission,
  safeControllerFunction(ProjectDocumentsController.favorites)
);
// A single page may or may not be in a project; documentPageAccess handles both.
projectDocumentsApiRouter.put(
  "/:id/favorite",
  documentFavoriteRateLimiter,
  ...documentPageAccess,
  safeControllerFunction(ProjectDocumentsController.setFavorite)
);
projectDocumentsApiRouter.get("/:id", ...documentPageAccess, safeControllerFunction(ProjectDocumentsController.getById));
projectDocumentsApiRouter.put("/:id", ...documentPageAccess, safeControllerFunction(ProjectDocumentsController.update));
projectDocumentsApiRouter.post("/:id/duplicate", ...documentPageAccess, safeControllerFunction(ProjectDocumentsController.duplicate));
projectDocumentsApiRouter.delete("/:id", ...documentPageAccess, safeControllerFunction(ProjectDocumentsController.remove));
projectDocumentsApiRouter.get("/:id/versions", ...documentPageAccess, safeControllerFunction(ProjectDocumentVersionsController.list));
projectDocumentsApiRouter.get("/:id/versions/:versionId", ...documentPageAccess, safeControllerFunction(ProjectDocumentVersionsController.getById));
projectDocumentsApiRouter.post("/:id/versions/:versionId/restore", ...documentPageAccess, safeControllerFunction(ProjectDocumentVersionsController.restore));

export default projectDocumentsApiRouter;
