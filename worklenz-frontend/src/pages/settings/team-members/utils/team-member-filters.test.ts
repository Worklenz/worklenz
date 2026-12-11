import { describe, expect, it } from 'vitest';
import { readTeamMemberFilters, writeTeamMemberFilters } from './team-member-filters';

describe('team member URL filters', () => {
  it('reads comma separated values and skips empty or unknown params', () => {
    const params = new URLSearchParams('department=a,b&status=&tab=members');
    expect(readTeamMemberFilters(params)).toEqual({ department: ['a', 'b'] });
  });

  it('writes filters, removes cleared ones and keeps unrelated params', () => {
    const params = new URLSearchParams('tab=members&practice=old');
    const next = writeTeamMemberFilters(params, { access: ['admin', 'member'], practice: [] });

    expect(next.get('access')).toBe('admin,member');
    expect(next.has('practice')).toBe(false);
    expect(next.get('tab')).toBe('members');
    expect(params.get('practice')).toBe('old');
  });
});
