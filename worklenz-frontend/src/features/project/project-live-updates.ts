// Live project updates for the project page (FR-6): when someone else edits the project's dates or
// colour, the open project in the store follows, so the Roadmap's markers and default bar colour
// update without a reload. Kept out of project-view.tsx so it can be tested on its own.
//
// Two rules matter here:
//  - Never use the `getProject` thunk for a live refresh. Its `pending` case sets `projectLoading`,
//    and project-view.tsx swaps the whole tab for a skeleton while that is true, which would unmount
//    the Roadmap and lose its scroll position and open sections. refreshProjectSilently() merges
//    into the store instead and leaves `projectLoading` alone.
//  - A project date is a calendar day ("YYYY-MM-DD"), not an instant. It is stored as that string;
//    the Roadmap reads it with parseProjectDate(), which builds a local-time Date from those digits,
//    so no time zone can move the marker to the neighbouring day.
import type { Dispatch, UnknownAction } from '@reduxjs/toolkit';
import type { RootState } from '@/app/store';
import { projectsApi } from '@/api/projects/projects.v1.api.service';
import { mergeProject } from '@/features/project/project.slice';
import { SocketEvents } from '@/shared/socket-events';
import { normalizeProjectDate } from './project-date-normalize';

export { normalizeProjectDate };

type AnyDispatch = Dispatch<UnknownAction> & ((thunk: any) => any);

export type ProjectDateKind = 'start' | 'end';

export interface ProjectDateEventPayload {
  project_id?: string;
  start_date?: string | null;
  end_date?: string | null;
}

/** Apply a PROJECT_START_DATE_CHANGE / PROJECT_END_DATE_CHANGE payload to the open project. */
export const applyProjectDateEvent = (
  dispatch: AnyDispatch,
  projectId: string | undefined,
  kind: ProjectDateKind,
  payload?: ProjectDateEventPayload | null
): boolean => {
  if (!projectId || !payload || payload.project_id !== projectId) return false;
  const field = kind === 'start' ? 'start_date' : 'end_date';
  // A cleared date arrives as null, or the key is missing: both remove that marker.
  const value = normalizeProjectDate(payload[field]);
  if (value === undefined) return false;
  dispatch(mergeProject({ [field]: value }));
  return true;
};

/**
 * Refetch the project and merge it into the store without ever raising `projectLoading`.
 * Used for PROJECT_DATA_CHANGE, whose payload carries no fields (so it cannot be applied directly).
 */
export const refreshProjectSilently =
  (projectId: string) =>
  async (dispatch: AnyDispatch, getState: () => RootState): Promise<boolean> => {
    if (!projectId) return false;
    const subscription = dispatch(
      projectsApi.endpoints.getProject.initiate(projectId, { subscribe: false, forceRefetch: true })
    );
    try {
      const response = await subscription.unwrap();
      const body = response?.body;
      // The user may have moved to another project while this was in flight.
      if (!body || getState().projectReducer?.project?.id !== projectId) return false;
      dispatch(mergeProject(body));
      return true;
    } catch {
      // The Roadmap keeps what it has; the next event or reload will correct it.
      return false;
    } finally {
      subscription.unsubscribe?.();
    }
  };

export interface ProjectLiveHandlerOptions {
  projectId: string | undefined;
  dispatch: AnyDispatch;
  /** Shown for every event, exactly as before (the toast keeps working). */
  notify: (descKey: string) => () => void;
}

/** The three project events, each doing its toast AND updating the store. */
export const createProjectLiveHandlers = ({
  projectId,
  dispatch,
  notify,
}: ProjectLiveHandlerOptions): Record<string, (payload?: any) => void> => {
  const toastDates = notify('projectDatesUpdatedDesc');
  const toastData = notify('projectDataUpdatedDesc');
  return {
    [SocketEvents.PROJECT_START_DATE_CHANGE.toString()]: (payload?: ProjectDateEventPayload) => {
      toastDates();
      applyProjectDateEvent(dispatch, projectId, 'start', payload);
    },
    [SocketEvents.PROJECT_END_DATE_CHANGE.toString()]: (payload?: ProjectDateEventPayload) => {
      toastDates();
      applyProjectDateEvent(dispatch, projectId, 'end', payload);
    },
    [SocketEvents.PROJECT_DATA_CHANGE.toString()]: () => {
      toastData();
      if (projectId) void dispatch(refreshProjectSilently(projectId));
    },
  };
};
