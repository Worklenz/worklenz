import { IMcpConnection } from '@/types/mcp/mcp-oauth.types';

/**
 * IDs of connections that have a newer one for the same assistant and member. An app that registers
 * itself again gets a second entry, though two entries can also be two devices.
 */
export const olderDuplicateIds = (connections: IMcpConnection[]): Set<string> => {
  const newest = new Map<string, IMcpConnection>();
  const older = new Set<string>();

  for (const connection of connections) {
    const key = `${connection.user_id ?? ''}:${connection.client_name.trim().toLowerCase()}`;
    const current = newest.get(key);
    if (!current) {
      newest.set(key, connection);
      continue;
    }
    const isNewer = Date.parse(connection.created_at) > Date.parse(current.created_at);
    older.add(isNewer ? current.id : connection.id);
    if (isNewer) newest.set(key, connection);
  }

  return older;
};
