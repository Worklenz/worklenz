import { Request, Express } from "express";
import { IPassportSession } from "./passport-session";
import { IProjectAccess } from "../shared/project-access.types";
import { IMcpAuth } from "../mcp/types";

export interface IMemberScope {
  memberIds: string[];
}
export interface IProjectFileMeta {
  extension: string;
  cleanFileName: string;
}

export interface IWorkLenzRequest extends Request {
  user?: IPassportSession;
  /** Set only for requests authenticated with an MCP bearer token. */
  mcpAuth?: IMcpAuth;
  memberScope?: IMemberScope;
  /** Set by the team documents router for pages that do not belong to a project. */
  standaloneDocs?: boolean;
  file?: Express.Multer.File;
  projectFileMeta?: IProjectFileMeta;
  /** Per-request cache for getProjectAccessForRequest (keyed by project id). */
  projectAccessCache?: Map<string, IProjectAccess>;
  /** Set by verifyProjectAccess when it moved this request to the project's workspace. */
  switchedWorkspace?: boolean;
  /**
   * Set for guests on Planner routes who lack "View all projects".
   * Team-wide Planner responses must omit every other project.
   */
  plannerVisibleProjectIds?: string[];
}
