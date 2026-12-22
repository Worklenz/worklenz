import { beforeEach, describe, expect, it } from 'vitest';
import {
  readSortPreference,
  SORT_STORAGE_KEY,
  sortMembersByField,
  sortTeamMembersByRole,
  writeSortPreference,
} from './team-member-sort';

const members = [
  { id: '1', name: 'dana', role_name: 'Member', projects_count: 2, department_name: 'Sales' },
  { id: '2', name: 'Alex', role_name: 'Member', projects_count: 10 },
  { id: '3', name: 'Chris', role_name: 'Owner', projects_count: 1, department_name: 'design' },
  { id: '4', name: 'Bea', role_name: 'Team Lead', projects_count: 5 },
];

const names = (data: Array<{ name?: string }>) => data.map(member => member.name);

describe('sortTeamMembersByRole', () => {
  it('orders by role level, then name', () => {
    expect(names(sortTeamMembersByRole(members, 'asc'))).toEqual(['Chris', 'Bea', 'Alex', 'dana']);
  });

  it('keeps names ascending when the role order is reversed', () => {
    expect(names(sortTeamMembersByRole(members, 'desc'))).toEqual(['Alex', 'dana', 'Bea', 'Chris']);
  });

  it('prefers the server role level over the role name', () => {
    const custom = { name: 'Zed', role_name: 'Custom admin', role_level: 2 };
    expect(names(sortTeamMembersByRole([...members, custom], 'asc')).slice(0, 2)).toEqual([
      'Chris',
      'Zed',
    ]);
  });
});

describe('sortMembersByField', () => {
  it('sorts project counts numerically', () => {
    expect(names(sortMembersByField(members, 'projects_count', 'desc'))).toEqual([
      'Alex',
      'Bea',
      'dana',
      'Chris',
    ]);
  });

  it.each([
    ['asc', ['Chris', 'dana', 'Alex', 'Bea']],
    ['desc', ['dana', 'Chris', 'Alex', 'Bea']],
  ] as const)('keeps unassigned departments last (%s)', (order, expected) => {
    expect(names(sortMembersByField(members, 'department_name', order))).toEqual(expected);
  });

  it('orders unassigned members by name', () => {
    const unassigned = [{ name: 'Zoe' }, { name: 'Bea' }];

    expect(names(sortMembersByField(unassigned, 'practice_name', 'desc'))).toEqual(['Bea', 'Zoe']);
  });

  it('does not mutate its input', () => {
    const copy = [...members];
    sortMembersByField(members, 'name', 'asc');
    expect(members).toEqual(copy);
  });
});

describe('sort preference', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips a saved preference', () => {
    writeSortPreference({ field: 'practice_name', order: 'desc' });
    expect(readSortPreference()).toEqual({ field: 'practice_name', order: 'desc' });
  });

  it.each([
    ['nothing saved', null],
    ['invalid JSON', '{'],
    ['a column that is no longer sortable', '{"field":"email","order":"asc"}'],
    ['an unknown order', '{"field":"name","order":"up"}'],
  ])('ignores %s', (_, raw) => {
    if (raw) localStorage.setItem(SORT_STORAGE_KEY, raw);
    expect(readSortPreference()).toBeNull();
  });
});
