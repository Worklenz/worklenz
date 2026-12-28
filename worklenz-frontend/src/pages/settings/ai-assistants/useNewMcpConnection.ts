import { useEffect, useRef, useState } from 'react';
import { IMcpConnection } from '@/types/mcp/mcp-oauth.types';

export const CONNECTION_CHECK_INTERVAL_MS = 5000;

const connectionSignature = (row: IMcpConnection): string =>
  [
    row.created_at ?? '',
    row.access_token_expires_at ?? '',
    row.refresh_token_expires_at ?? '',
    Array.isArray(row.scopes) ? row.scopes.join(',') : '',
  ].join('|');

const snapshotConnections = (rows: IMcpConnection[]): Map<string, string> =>
  new Map(rows.map(row => [row.id, connectionSignature(row)]));

/**
 * While `active`, checks the user's connections and returns one that was added
 * or reconnected (token/scope update) after watching began.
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
    let known = listed.current ? snapshotConnections(listed.current) : null;

    const check = async () => {
      if (isChecking || document.hidden) return;
      isChecking = true;
      const rows = await fetchConnections();
      isChecking = false;
      if (!isWatching || !rows) return;

      const changed =
        known &&
        rows.find(row => {
          const prev = known?.get(row.id);
          return prev === undefined || prev !== connectionSignature(row);
        });
      known = snapshotConnections(rows);
      if (changed) setConnection(changed);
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
