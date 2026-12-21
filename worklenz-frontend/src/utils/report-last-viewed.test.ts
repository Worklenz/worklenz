import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getLastViewed, setLastViewed } from './report-last-viewed';

const session = vi.hoisted(() => ({ current: { id: 'viewer', team_id: 'team-1' } }));
vi.mock('@/utils/session-helper', () => ({ getUserSession: () => session.current }));

describe('last viewed reports', () => {
  beforeEach(() => {
    localStorage.clear();
    session.current = { id: 'viewer', team_id: 'team-1' };
  });

  it('keeps the same filters apart for each team and viewer', () => {
    setLastViewed('filters', '10:10:');

    session.current = { id: 'viewer', team_id: 'team-2' };
    expect(getLastViewed('filters')).toBeUndefined();

    session.current = { id: 'someone-else', team_id: 'team-1' };
    expect(getLastViewed('filters')).toBeUndefined();

    session.current = { id: 'viewer', team_id: 'team-1' };
    expect(getLastViewed('filters')).toBe('10:10:');
  });
});
