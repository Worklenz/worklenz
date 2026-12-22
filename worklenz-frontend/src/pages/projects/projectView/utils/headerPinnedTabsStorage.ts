export const headerPinnedTabsStorageKey = (projectId: string): string =>
  `worklenz.headerPinnedTabs.${projectId}`;

export const readHeaderPinnedTabs = (projectId: string): string[] => {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(headerPinnedTabsStorageKey(projectId)) || '[]'
    );
    return Array.isArray(stored)
      ? stored.filter((key): key is string => typeof key === 'string')
      : [];
  } catch {
    return [];
  }
};

export const writeHeaderPinnedTabs = (projectId: string, tabKeys: string[]): void => {
  try {
    localStorage.setItem(headerPinnedTabsStorageKey(projectId), JSON.stringify(tabKeys));
  } catch {
    // Storage can be unavailable (private mode / quota); pinning then lasts for this session only.
  }
};
