import { useEffect, useState } from 'react';
import { IMcpConnection } from '@/types/mcp/mcp-oauth.types';

export const CONNECTION_CHECK_INTERVAL_MS = 5000;

/**
 * While `active`, checks the user's connections and returns one that appeared after watching began.
 * Checks pause while the tab is hidden and run again as soon as the user comes back.
 */
export const useNewMcpConnection = (
  active: boolean,
  fetchConnections: () => Promise<IMcpConnection[] | null>
): IMcpConnection | null => {
  const [connection, setConnection] = useState<IMcpConnection | null>(null);

  useEffect(() => {
    if (!active) return;

    let isWatching = true;
    let isChecking = false;
    let knownIds: Set<string> | null = null;

    const check = async () => {
      if (isChecking || document.hidden) return;
      isChecking = true;
      const rows = await fetchConnections();
      isChecking = false;
      if (!isWatching || !rows) return;

      const added = knownIds && rows.find(row => !knownIds?.has(row.id));
      knownIds = new Set(rows.map(row => row.id));
      if (added) setConnection(added);
    };

    void check();
    const timer = window.setInterval(() => void check(), CONNECTION_CHECK_INTERVAL_MS);
    const onVisibilityChange = () => void check();
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      isWatching = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      setConnection(null);
    };
  }, [active, fetchConnections]);

  return connection;
};
