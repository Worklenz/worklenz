import { NextFunction } from "express";

import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { attachDocumentScope } from "./project-document-access";
import idParamValidator from "./validators/id-param-validator";
import requireProjectPermission from "./validators/require-project-permission";
import verifyProjectAccess from "./verify-project-access";

/** Runs a project check only for pages that are in a project. */
const forProjectPages = (check: (req: IWorkLenzRequest, res: IWorkLenzResponse, next: NextFunction) => unknown) =>
  (req: IWorkLenzRequest, res: IWorkLenzResponse, next: NextFunction) =>
    req.standaloneDocs ? next() : check(req, res, next);

/** Authorization for a route that names one page, whether or not it is in a project. */
export const documentPageAccess = [
  idParamValidator,
  attachDocumentScope,
  forProjectPages(verifyProjectAccess("query", "project_id")),
  // Only the project the page is in counts, never a project id the caller supplied.
  forProjectPages(requireProjectPermission("docs", { sources: ["query.project_id"] })),
];
