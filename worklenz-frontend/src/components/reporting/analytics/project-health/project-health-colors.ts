import type { ProjectHealthTone } from '@/types/reporting/analytics-project-health.types';

/**
 * Canonical health tone colors for KPI tiles, donut, and table fallbacks.
 * Do not use per-project DB `health_color` for report chrome — org seed data
 * can disagree with these semantics and desync cards vs chart.
 */
export const PROJECT_HEALTH_TONE_COLORS: Record<ProjectHealthTone, string> = {
  on_track: '#2b9a66',
  at_risk: '#e09a17',
  off_track: '#e5484d',
  not_set: '#7c8392',
};
