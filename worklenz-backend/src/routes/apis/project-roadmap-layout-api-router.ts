import express from "express";

import ProjectRoadmapLayoutController from "../../controllers/project-roadmap-layout-controller";
import verifyProjectAccess, { verifyNonGuestProjectAccess } from "../../middlewares/verify-project-access";
import safeControllerFunction from "../../shared/safe-controller-function";
import { requireProjectWorkspaceFeature } from "../../shared/entitlements/gates";

// Mounted at /projects/:projectId/roadmap-layout. The owner/admin/project-manager check lives in the
// controller (it needs the resolved project access); guests are stopped here.
const projectRoadmapLayoutApiRouter = express.Router({ mergeParams: true });

projectRoadmapLayoutApiRouter.get(
  "/",
  verifyProjectAccess("params", "projectId"),
  requireProjectWorkspaceFeature("roadmap_layout"),
  safeControllerFunction(ProjectRoadmapLayoutController.get),
);

projectRoadmapLayoutApiRouter.put(
  "/",
  verifyProjectAccess("params", "projectId"),
  requireProjectWorkspaceFeature("roadmap_layout"),
  verifyNonGuestProjectAccess("params", "projectId"),
  safeControllerFunction(ProjectRoadmapLayoutController.save),
);

projectRoadmapLayoutApiRouter.post(
  "/undo",
  verifyProjectAccess("params", "projectId"),
  requireProjectWorkspaceFeature("roadmap_layout"),
  verifyNonGuestProjectAccess("params", "projectId"),
  safeControllerFunction(ProjectRoadmapLayoutController.undo),
);

export default projectRoadmapLayoutApiRouter;
