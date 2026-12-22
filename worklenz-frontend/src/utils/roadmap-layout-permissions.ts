import type { SavedViewVisibility } from '@/types/project/project-saved-views.types';

/**
 * Who may change what on the Roadmap, mirroring the server's rules
 * (worklenz-backend/src/shared/roadmap-layouts.ts and project-saved-views-controller.ts).
 * The server is the authority; these only decide what the UI offers.
 */
export interface RoadmapActor {
  userId?: string | null;
  isGuest: boolean;
  /** Team owner or admin. */
  isOwnerOrAdmin: boolean;
  isProjectManager: boolean;
}

export const ROADMAP_TAB_NAME_MAX_LENGTH = 100;

/** Owner, admin or project manager. Guests never qualify. */
export const canManageSharedRoadmap = (actor: RoadmapActor): boolean =>
  !actor.isGuest && (actor.isOwnerOrAdmin || actor.isProjectManager);

/** Anyone but a guest may keep a personal Roadmap tab. */
export const canCreateRoadmapTab = (actor: RoadmapActor): boolean => !actor.isGuest;

/** What "Save as new tab" creates for this user. */
export const newRoadmapTabVisibility = (actor: RoadmapActor): SavedViewVisibility =>
  canManageSharedRoadmap(actor) ? 'shared' : 'personal';

export interface RoadmapTabRef {
  visibility: SavedViewVisibility;
  created_by: string | null;
}

/**
 * Save, undo, rename and delete on an existing Roadmap tab. Personal tab: only its creator
 * (admins included). Shared tab: owner, admin or project manager. The built-in tab (no `tab`) is
 * managed like a shared one.
 */
export const canEditRoadmapTab = (actor: RoadmapActor, tab?: RoadmapTabRef | null): boolean => {
  if (actor.isGuest) return false;
  if (tab?.visibility === 'personal') return !!actor.userId && tab.created_by === actor.userId;
  return canManageSharedRoadmap(actor);
};

export const isSaveEnabled = (input: {
  canSave: boolean;
  previewRule: string;
  savedRule: string;
  busy?: boolean;
}): boolean => input.canSave && !input.busy && input.previewRule !== input.savedRule;

/** Undo restores the previous saved rule; there is nothing to restore on a tab never saved. */
export const isUndoEnabled = (input: {
  canSave: boolean;
  canUndo: boolean;
  busy?: boolean;
}): boolean => input.canSave && input.canUndo && !input.busy;

export type RoadmapTabNameError = 'required' | 'tooLong' | 'duplicate';

/** Name rules for "Save as new tab": required, at most 100 chars, unique (any case) among visible tabs. */
export const validateRoadmapTabName = (
  rawName: string,
  visibleTabNames: string[]
): RoadmapTabNameError | null => {
  const name = rawName.trim();
  if (!name) return 'required';
  if (name.length > ROADMAP_TAB_NAME_MAX_LENGTH) return 'tooLong';
  const taken = visibleTabNames.some(existing => existing.trim().toLowerCase() === name.toLowerCase());
  return taken ? 'duplicate' : null;
};
