export const SAVED_VIEW_CONFIG_VERSION = 1;

export type SavedViewBaseView = 'tasks-list' | 'roadmap';
export type SavedViewVisibility = 'shared' | 'personal';

/** Task List state captured by a saved view. Mirrors the backend validator in src/shared/project-saved-views.ts. */
export interface ISavedViewConfig {
  version: number;
  priorities: string[];
  statuses: string[];
  phases: string[];
  members: string[];
  labels: string[];
  search: string;
  archived: boolean;
  group: 'status' | 'priority' | 'phase' | 'assignee';
  sort_field: string;
  sort_order: 'ASC' | 'DESC';
}

export interface IProjectSavedView {
  id: string;
  project_id: string;
  name: string;
  base_view: 'tasks-list';
  config: ISavedViewConfig;
  sort_order: number;
  visibility?: SavedViewVisibility;
  can_undo?: boolean;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
}

/** Roadmap tab config: only the task colour rule. Mirrors RoadmapSavedViewConfig on the backend. */
export interface IRoadmapSavedViewConfig {
  version: number;
  task_color: RoadmapTaskColor;
}

/** The rules the backend accepts and stores. */
export type RoadmapTaskColor = 'default' | 'phase' | 'status' | 'priority' | 'none';

/** A saved view whose base_view is 'roadmap' (a Roadmap tab). */
export interface IRoadmapSavedView extends Omit<IProjectSavedView, 'base_view' | 'config'> {
  base_view: 'roadmap';
  config: IRoadmapSavedViewConfig;
  visibility: SavedViewVisibility;
  can_undo: boolean;
}

/** What the list endpoint returns: both kinds, told apart by base_view. */
export type IAnySavedView = IProjectSavedView | IRoadmapSavedView;

export interface ICreateSavedViewBody {
  name: string;
  base_view: 'tasks-list';
  config: ISavedViewConfig;
}

export interface ICreateRoadmapViewBody {
  name: string;
  base_view: 'roadmap';
  config: IRoadmapSavedViewConfig;
  visibility: SavedViewVisibility;
}

export interface IUpdateSavedViewBody {
  name?: string;
  config?: ISavedViewConfig;
}

export interface IUpdateRoadmapViewBody {
  name?: string;
  config?: IRoadmapSavedViewConfig;
}

/** The built-in Roadmap tab's saved layout. */
export interface IRoadmapLayout {
  task_color: RoadmapTaskColor;
  can_undo: boolean;
}
