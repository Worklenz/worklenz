// Shared helpers for Roadmap layouts and Roadmap tabs (#2610): who may manage them, the
// "layout changed" socket broadcast, and cleanup of a removed member's personal tabs.
import db from "../config/db";
import { IProjectAccess } from "./project-access.types";
import { TEAM_ROLE_NAMES } from "./team-permissions";
import { IO } from "./io";
import { SocketEvents } from "../socket.io/events";

type Queryable = { query: (text: string, params?: unknown[]) => Promise<unknown> };

/** Team owner, team admin or project manager of this project. Guests never qualify. */
export function canManageSharedRoadmapLayout(access: IProjectAccess): boolean {
  if (access.isGuest || !access.isProjectMember) return false;
  return (
    access.teamRole === TEAM_ROLE_NAMES.OWNER ||
    access.teamRole === TEAM_ROLE_NAMES.ADMIN ||
    access.isProjectManager
  );
}

export type RoadmapLayoutChangeAction = "saved" | "undone" | "renamed" | "deleted";

export interface RoadmapLayoutChangedPayload {
  project_id: string;
  /** "layout" = the built-in Roadmap tab; "view" = a Roadmap saved view (tab). */
  kind: "layout" | "view";
  action: RoadmapLayoutChangeAction;
  view_id?: string;
}

/** Tells everyone with the project open to refetch their Roadmap layout / tabs. */
export function emitRoadmapLayoutChanged(payload: RoadmapLayoutChangedPayload): void {
  IO.emitToProjectRoom(payload.project_id, SocketEvents.ROADMAP_LAYOUT_CHANGED, payload);
}

/** Deletes one user's personal Roadmap tabs in the given projects (shared tabs are kept). */
export async function deletePersonalRoadmapViews(
  userId: string | null | undefined,
  projectIds: string[],
  client: Queryable = db as unknown as Queryable
): Promise<void> {
  if (!userId || !projectIds.length) return;
  await client.query(
    `DELETE FROM project_saved_views
     WHERE created_by = $1
       AND project_id = ANY($2::UUID[])
       AND base_view = 'roadmap'
       AND visibility = 'personal'`,
    [userId, projectIds]
  );
}

/** Same, for every project of a team: used when a member leaves the whole team. */
export async function deletePersonalRoadmapViewsInTeam(
  userId: string | null | undefined,
  teamId: string,
  client: Queryable = db as unknown as Queryable
): Promise<void> {
  if (!userId || !teamId) return;
  await client.query(
    `DELETE FROM project_saved_views
     WHERE created_by = $1
       AND base_view = 'roadmap'
       AND visibility = 'personal'
       AND project_id IN (SELECT id FROM projects WHERE team_id = $2)`,
    [userId, teamId]
  );
}
