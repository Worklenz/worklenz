// Tells everyone with the project open that its phases changed, so a Roadmap can refetch without
// waiting for its poll. Call it only AFTER the write has committed (a plain db.query is
// autocommit; inside a transaction, call it after COMMIT), so a rolled-back write sends nothing.
// The payload is ids and an action only: never a phase name or colour.
import { IO } from "./io";
import { SocketEvents } from "../socket.io/events";

export type ProjectPhasesAction =
  | "created"
  | "renamed"
  | "recolored"
  | "updated"
  | "reordered"
  | "deleted";

export interface ProjectPhasesUpdatedPayload {
  project_id: string;
  action: ProjectPhasesAction;
  phase_id?: string;
}

/** One action for an edit that may touch a name, a colour and dates in the same request. */
export function phaseEditAction(changed: {
  name?: boolean;
  color?: boolean;
  dates?: boolean;
}): ProjectPhasesAction {
  const kinds = [changed.name, changed.color, changed.dates].filter(Boolean).length;
  if (kinds === 1 && changed.name) return "renamed";
  if (kinds === 1 && changed.color) return "recolored";
  return "updated";
}

export function emitProjectPhasesUpdated(
  projectId: string | null | undefined,
  action: ProjectPhasesAction,
  phaseId?: string | null
): void {
  if (!projectId) return;
  const payload: ProjectPhasesUpdatedPayload = { project_id: projectId, action };
  if (phaseId) payload.phase_id = phaseId;
  try {
    IO.emitToProjectRoom(projectId, SocketEvents.PROJECT_PHASES_UPDATED, payload);
  } catch (error) {
    // A socket problem must never fail the request that already succeeded.
    console.error("[PROJECT_PHASES_UPDATED] emit failed:", error);
  }
}
