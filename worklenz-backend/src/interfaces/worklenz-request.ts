import { Request, Express } from "express";
import { IPassportSession } from "./passport-session";
import { IProjectAccess } from "../shared/project-access.types";
import { IMcpAuth } from "../mcp/types";
import { IPublicApiAuth } from "../public-api/types";

export interface ITokenAuth {
  kind: "mcp" | "public_api";
  teamId: string;
  organizationId: string;
  userId: string;
  scopes: Array<"read" | "write">;
}

export interface IMemberScope {
  memberIds: string[];
}
export interface IProjectFileMeta {
  extension: string;
  cleanFileName: string;
}

export interface IWorkLenzRequest extends Request {
  user?: IPassportSession;
  /** Set for requests authenticated with a workspace-bound bearer token (MCP or Public API /v1). */
  tokenAuth?: ITokenAuth;
  /** Set only for requests authenticated with an MCP bearer token. */
  mcpAuth?: IMcpAuth;
  /** Set only for requests authenticated with a Public API (/v1) key. */
  publicApiAuth?: IPublicApiAuth;
  /** Request ID assigned to /v1 requests for error correlation and usage logs. */
  publicApiRequestId?: string;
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
  /** Set by the Client Portal gate for an account owner: the only clients they may see. */
  portalClientIds?: string[];
  /** Set when the caller was let in as the manager of this project, not as an account owner. */
  portalManagedProjectId?: string;
}
