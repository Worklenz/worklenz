import express from "express";

import DocumentSharingController from "../../controllers/document-sharing-controller";
import ProjectDocumentsController from "../../controllers/project-documents-controller";
import TeamDocumentsController from "../../controllers/team-documents-controller";
import { documentPageAccess } from "../../middlewares/document-page-access";
import { requireTeamDocs } from "../../middlewares/project-document-access";
import safeControllerFunction from "../../shared/safe-controller-function";
import { requireFeature } from "../../shared/entitlements/gates";

/**
 * The team's view of documents. Reading and writing one page goes through
 * /project-documents/:id, which also serves pages that have no project.
 */
const teamDocumentsApiRouter = express.Router();
teamDocumentsApiRouter.use(requireFeature("project_docs"));

teamDocumentsApiRouter.get("/search", safeControllerFunction(TeamDocumentsController.search));
teamDocumentsApiRouter.get("/favorites", safeControllerFunction(TeamDocumentsController.favorites));
teamDocumentsApiRouter.get("/mention-targets", safeControllerFunction(TeamDocumentsController.mentionTargets));
teamDocumentsApiRouter.get("/", safeControllerFunction(TeamDocumentsController.list));
// Create and reorder pages that have no project.
teamDocumentsApiRouter.post("/", requireTeamDocs, safeControllerFunction(ProjectDocumentsController.create));
teamDocumentsApiRouter.put("/reorder", requireTeamDocs, safeControllerFunction(ProjectDocumentsController.reorder));

teamDocumentsApiRouter.get("/:id/share", ...documentPageAccess, safeControllerFunction(DocumentSharingController.getShare));
teamDocumentsApiRouter.put("/:id/share", ...documentPageAccess, safeControllerFunction(DocumentSharingController.updateShare));
teamDocumentsApiRouter.post("/:id/share/regenerate", ...documentPageAccess, safeControllerFunction(DocumentSharingController.regenerate));
teamDocumentsApiRouter.put("/:id/project", ...documentPageAccess, safeControllerFunction(DocumentSharingController.move));

export default teamDocumentsApiRouter;
