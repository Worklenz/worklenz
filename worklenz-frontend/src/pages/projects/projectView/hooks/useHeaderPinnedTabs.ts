import { useCallback, useEffect, useState } from 'react';
import { readHeaderPinnedTabs, writeHeaderPinnedTabs } from '../utils/headerPinnedTabsStorage';

export interface UseHeaderPinnedTabsResult {
  headerPinnedTabs: string[];
  toggleHeaderPinnedTab: (key: string, pinned: boolean) => void;
}

export const useHeaderPinnedTabs = (projectId: string | undefined): UseHeaderPinnedTabsResult => {
  // Overflow ("More") tabs the user chose to show in the header, remembered per project.
  const [headerPinnedTabs, setHeaderPinnedTabs] = useState<string[]>([]);

  useEffect(() => {
    setHeaderPinnedTabs(projectId ? readHeaderPinnedTabs(projectId) : []);
  }, [projectId]);

  const toggleHeaderPinnedTab = useCallback(
    (key: string, pinned: boolean) => {
      if (!projectId) return;
      setHeaderPinnedTabs(previous => {
        const next = pinned
          ? Array.from(new Set([...previous, key]))
          : previous.filter(tabKey => tabKey !== key);
        writeHeaderPinnedTabs(projectId, next);
        return next;
      });
    },
    [projectId]
  );

  return { headerPinnedTabs, toggleHeaderPinnedTab };
};
