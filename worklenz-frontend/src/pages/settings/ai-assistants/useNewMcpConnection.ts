import { useEffect, useRef, useState } from 'react';
import { IMcpConnection } from '@/types/mcp/mcp-oauth.types';

export const CONNECTION_CHECK_INTERVAL_MS = 5000;

/**
 * While `active`, checks the user's connections and returns one that was not among
 * `listedConnections` when watching began.
 * Checks pause while the tab is hidden and run again as soon as the user comes back.
 */
export const useNewMcpConnection = (
  active: boolean,
  fetchConnections: () => Promise<IMcpConnection[] | null>,
  listedConnections?: IMcpConnection[]
): IMcpConnection | null => {
  const [connection, setConnection] = useState<IMcpConnection | null>(null);
  // Read once when watching begins; later list updates must not move the starting point.
  const listed = useRef(listedConnections);
  listed.current = listedConnections;

  useEffect(() => {
    if (!active) return;

    let isWatching = true;
    let isChecking = false;
    // Taken from the page's list so that a connection approved before the first check still counts.
    let knownIds = listed.current ? new Set(listed.current.map(row => row.id)) : null;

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
