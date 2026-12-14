import { useEffect, useRef } from 'react';

const teamIdsKey = (teamIds: readonly string[]): string =>
  [...teamIds].map(String).sort().join(',');

/** Run a project-options load only while its report, session, and teams remain current. */
export const useAnalyticsProjectOptionsLoader = (
  teamIds: string[],
  scope: string,
  load: (teamIds: string[], isCurrent: () => boolean) => Promise<void>
): void => {
  const teamsKey = teamIdsKey(teamIds);
  const requestKey = `${scope}::${teamsKey}`;
  const latestRequestKey = useRef(requestKey);
  latestRequestKey.current = requestKey;
  // Keep the latest loader without re-firing when its identity changes (e.g. seed ref churn).
  const loadRef = useRef(load);
  loadRef.current = load;
  // Preserve the team id list that matches the current request key for the in-flight call.
  const teamIdsRef = useRef(teamIds);
  teamIdsRef.current = teamIds;

  useEffect(() => {
    let isActive = true;
    const teamsSnapshot = teamIdsRef.current;
    const isCurrent = () => isActive && latestRequestKey.current === requestKey;
    void loadRef.current(teamsSnapshot, isCurrent);
    return () => {
      isActive = false;
    };
    // teamIds content is represented by requestKey (scope + sorted team ids).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);
};

/** A partial team response must not be used to reconcile saved selections. */
export const areAnalyticsProjectResponsesComplete = (
  responses: ReadonlyArray<{ done: boolean; body: unknown }>
): boolean => responses.every(response => response.done && Array.isArray(response.body));
