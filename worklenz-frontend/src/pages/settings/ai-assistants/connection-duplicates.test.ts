import { describe, expect, it } from 'vitest';

import { IMcpConnection } from '@/types/mcp/mcp-oauth.types';
import { olderDuplicateIds } from './connection-duplicates';

const row = (id: string, client_name: string, day: number, user_id?: string) =>
  ({ id, client_name, user_id, created_at: `2026-01-0${day}T00:00:00.000Z` }) as IMcpConnection;

describe('olderDuplicateIds', () => {
  it('marks every entry but the newest for the same assistant, in any order', () => {
    const ids = olderDuplicateIds([
      row('a', 'Claude', 2),
      row('b', 'claude ', 3),
      row('c', 'Claude', 1),
    ]);

    expect([...ids].sort()).toEqual(['a', 'c']);
  });

  it('keeps different assistants and different members apart', () => {
    const ids = olderDuplicateIds([
      row('a', 'Claude', 1, 'u1'),
      row('b', 'Claude', 2, 'u2'),
      row('c', 'Cursor', 3, 'u1'),
    ]);

    expect(ids.size).toBe(0);
  });
});
