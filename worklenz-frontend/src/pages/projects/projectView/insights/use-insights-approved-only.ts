import { useEffect, useState } from 'react';
import { projectInsightsApiService } from '@/api/projects/insights/project-insights.api.service';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useReportsApprovedOnly } from '@/features/timesheets/useReportsApprovedOnly';
import type { IApprovedOnlyMeta } from '@/types/common.types';
import logger from '@/utils/errorLogger';

/**
 * The tab header's label and pending hours. The overview figures carry them for the whole project,
 * so one label serves all three segments. Asks nothing while the setting is off.
 */
export const useInsightsApprovedOnly = (
  projectId: string | undefined,
  includeArchived: boolean,
  refreshTimestamp: unknown
) => {
  const on = useReportsApprovedOnly();
  const showAll = useAppSelector(state => state.approvedOnlyReducer.showAll);
  const [meta, setMeta] = useState<IApprovedOnlyMeta | undefined>(undefined);

  useEffect(() => {
    if (!on || !projectId) {
      setMeta(undefined);
      return;
    }
    let current = true;
    projectInsightsApiService
      .getProjectOverviewData(projectId, includeArchived, showAll)
      .then(res => {
        if (current) setMeta(res.approved_only);
      })
      .catch(error => logger.error('Error fetching approved time status', error));
    return () => {
      current = false;
    };
  }, [on, projectId, includeArchived, showAll, refreshTimestamp]);

  return meta;
};
