import type { ComponentType, ReactNode } from 'react';

/** Team settings manage workspace connections; the project modal manages one project's setup. */
export type IntegrationCenterScope = 'team' | 'project';

/**
 * How an integration relates to the current scope.
 * - connected: active for this scope (the team, or this project)
 * - attention: connected but needs action, such as reauthorizing
 * - team: connected for the team but not set up for this project
 * - available: not connected
 * - locked: the plan does not include it
 * - loading / unknown: status is still loading or could not be loaded
 */
export type IntegrationEntryStatus =
  'connected' | 'attention' | 'team' | 'available' | 'locked' | 'loading' | 'unknown';

export interface IntegrationCenterEntry {
  /** Unique across all sources. Also the id passed to `IntegrationDetail`. */
  id: string;
  name: string;
  description: string;
  icon: ReactNode;
  /** messaging | issue-tracking | import | ai-assistants, or any other key. */
  category: string;
  status: IntegrationEntryStatus;
  /** Overrides the default status label. */
  statusText?: string;
  /** Short context shown under the name in the list, e.g. a workspace or channel. */
  summary?: string;
  /** Optional status badge shown next to the name, e.g. "BETA". */
  badgeLabel?: string;
  /** Plan tag such as "Pro" or "Business". */
  planLabel?: string;
  /** Extra search terms. */
  keywords?: string[];
  order?: number;
}

export interface IntegrationSourceState {
  entries: IntegrationCenterEntry[];
  loading?: boolean;
  /** Shown above the list when the source failed to load. */
  error?: string | null;
  onRetry?: () => void;
}

/** Props every integration source receives, built in or add-on. */
export interface IntegrationSourceProps {
  projectId?: string;
}

export interface IntegrationSourceDefinition {
  key: string;
  component: ComponentType<IntegrationSourceProps>;
}
