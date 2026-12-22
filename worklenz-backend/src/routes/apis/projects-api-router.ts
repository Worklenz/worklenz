import express from "express";

import ProjectsListController from "../../controllers/projects/projects-list-controller";
import ProjectsDetailsController from "../../controllers/projects/projects-details-controller";
import ProjectsManageController from "../../controllers/projects/projects-manage-controller";
import ProjectsPreferencesController from "../../controllers/projects/projects-preferences-controller";
import ProjectsArchiveController from "../../controllers/projects/projects-archive-controller";
import ProjectsMaintenanceController from "../../controllers/projects/projects-maintenance-controller";
import ProgressTrackingController from "../../controllers/reporting/progress-tracking/progress-tracking-controller";
import ProjectStatusCategoryOrderController from "../../controllers/project-status-category-order-controller";

import idParamValidator from "../../middlewares/validators/id-param-validator";
import projectsBodyValidator from "../../middlewares/validators/projects-body-validator";
import teamOwnerOrAdminValidator from "../../middlewares/validators/team-owner-or-admin-validator";
import safeControllerFunction from "../../shared/safe-controller-function";
import { requireProjectPermission } from "../../middlewares/validators/require-project-permission";
import projectMemberValidator from "../../middlewares/validators/project-member-validator";
import verifyProjectAccess from "../../middlewares/verify-project-access";
import { requireWritableMember } from "../../middlewares/read-only-member-middleware";
import projectFilesApiRouter from "./project-files-api-router";
import projectLinksApiRouter from "./project-links-api-router";
import projectSavedViewsApiRouter from "./project-saved-views-api-router";
import projectRoadmapLayoutApiRouter from "./project-roadmap-layout-api-router";
import taskExportApiRouter from "./task-export-api-router";

const projectsApiRouter = express.Router();

// db changes. One time only
projectsApiRouter.get(
  "/update-exist-phase-colors",
  requireWritableMember,
  safeControllerFunction(ProjectsMaintenanceController.updateExistPhaseColors),
);
projectsApiRouter.get(
  "/update-exist-sort-order",
  requireWritableMember,
  safeControllerFunction(ProjectsMaintenanceController.updateExistSortOrder),
);

projectsApiRouter.post(
  "/",
  teamOwnerOrAdminValidator,
  projectsBodyValidator,
  safeControllerFunction(ProjectsManageController.create),
);
projectsApiRouter.get("/", safeControllerFunction(ProjectsListController.get));
projectsApiRouter.get(
  "/grouped",
  safeControllerFunction(ProjectsListController.getGrouped),
);
projectsApiRouter.get(
  "/my-task-projects",
  safeControllerFunction(ProjectsListController.getMyProjectsToTasks),
);
projectsApiRouter.get(
  "/my-projects",
  safeControllerFunction(ProjectsListController.getMyProjects),
);
projectsApiRouter.get(
  "/all",
  safeControllerFunction(ProjectsListController.getAllProjects),
);
projectsApiRouter.get(
  "/tasks",
  safeControllerFunction(ProjectsListController.getAllTasks),
);
projectsApiRouter.get(
  "/members/:id",
  idParamValidator,
  verifyProjectAccess("params", "id"),
  safeControllerFunction(ProjectsDetailsController.getMembersByProjectId),
);
projectsApiRouter.get(
  "/overview/:id",
  idParamValidator,
  verifyProjectAccess("params", "id"),
  safeControllerFunction(ProjectsDetailsController.getOverview),
);
projectsApiRouter.get(
  "/overview-members/:id",
  idParamValidator,
  verifyProjectAccess("params", "id"),
  safeControllerFunction(ProjectsDetailsController.getOverviewMembers),
);
projectsApiRouter.get(
  "/favorite/:id",
  idParamValidator,
  verifyProjectAccess("params", "id"),
  safeControllerFunction(ProjectsPreferencesController.toggleFavorite),
);
projectsApiRouter.get(
  "/archive/:id",
  idParamValidator,
  verifyProjectAccess("params", "id"),
  safeControllerFunction(ProjectsArchiveController.toggleArchive),
);
projectsApiRouter.get(
  "/delivery-confidence/:id",
  idParamValidator,
  verifyProjectAccess("params", "id"),
  safeControllerFunction(ProgressTrackingController.getByProject),
);
projectsApiRouter.patch(
  "/delivery-confidence/:id",
  idParamValidator,
  verifyProjectAccess("params", "id"),
  safeControllerFunction(ProgressTrackingController.update),
);
projectsApiRouter.get(
  "/:id",
  idParamValidator,
  verifyProjectAccess("params", "id"),
  safeControllerFunction(ProjectsDetailsController.getById),
);
projectsApiRouter.put(
  "/update-pinned-view",
  verifyProjectAccess("body", "project_id"),
  projectMemberValidator,
  safeControllerFunction(ProjectsPreferencesController.updatePinnedView),
);
projectsApiRouter.put(
  "/:id",
  requireProjectPermission("settings", {
    sources: ["query.current_project_id", "params.id"],
  }),
  idParamValidator,
  projectsBodyValidator,
  safeControllerFunction(ProjectsManageController.update),
);
const requireStatusCategoryOrderPermission = requireProjectPermission("statuses", {
  sources: ["params.id", "query.current_project_id"],
});

projectsApiRouter.put(
  "/:id/status-category-order",
  idParamValidator,
  requireStatusCategoryOrderPermission,
  safeControllerFunction(ProjectStatusCategoryOrderController.updateCategoryOrder)
);

projectsApiRouter.delete(
  "/:id/status-category-order",
  idParamValidator,
  requireStatusCategoryOrderPermission,
  safeControllerFunction(ProjectStatusCategoryOrderController.resetCategoryOrder)
);

projectsApiRouter.delete(
  "/:id",
  requireProjectPermission("delete", {
    sources: ["params.id", "query.current_project_id"],
  }),
  idParamValidator,
  safeControllerFunction(ProjectsManageController.deleteById),
);
projectsApiRouter.get(
  "/archive-all/:id",
  requireProjectPermission("archive", {
    sources: ["params.id", "query.current_project_id"],
  }),
  idParamValidator,
  safeControllerFunction(ProjectsArchiveController.toggleArchiveAll),
);

projectsApiRouter.use("/:projectId/files", projectFilesApiRouter);
projectsApiRouter.use("/:projectId/links", projectLinksApiRouter);
projectsApiRouter.use("/:projectId/saved-views", projectSavedViewsApiRouter);
projectsApiRouter.use("/:projectId/roadmap-layout", projectRoadmapLayoutApiRouter);
projectsApiRouter.use("/:projectId/task-exports", taskExportApiRouter);

export default projectsApiRouter;
