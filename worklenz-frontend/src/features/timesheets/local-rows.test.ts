import { beforeEach, describe, expect, it } from 'vitest';
import { loadLocalRows, saveLocalRows, type LocalRow } from './local-rows';

const row: LocalRow = { taskId: 't1', taskName: 'Task', projectId: 'p1', projectName: 'Proj', projectColor: null };

describe('local rows', () => {
  beforeEach(() => localStorage.clear());

  it('keeps rows per user and week', () => {
    saveLocalRows('u1', '2026-12-12', [row]);
    expect(loadLocalRows('u1', '2026-12-12')).toEqual([row]);
    expect(loadLocalRows('u1', '2026-12-05')).toEqual([]);
    expect(loadLocalRows('u2', '2026-12-12')).toEqual([]);
  });

  it('removes the entry when the list is empty', () => {
    saveLocalRows('u1', '2026-12-12', [row]);
    saveLocalRows('u1', '2026-12-12', []);
    expect(loadLocalRows('u1', '2026-12-12')).toEqual([]);
  });

  it('ignores bad stored data and a missing user', () => {
    localStorage.setItem('worklenz.timesheets.rows.u1.2026-12-12', '{oops');
    expect(loadLocalRows('u1', '2026-12-12')).toEqual([]);
    localStorage.setItem('worklenz.timesheets.rows.u1.2026-12-12', JSON.stringify([{ nope: 1 }, row]));
    expect(loadLocalRows('u1', '2026-12-12')).toEqual([row]);
    expect(loadLocalRows(undefined, '2026-12-12')).toEqual([]);
    expect(() => saveLocalRows(undefined, '2026-12-12', [row])).not.toThrow();
  });

  it('does not throw when storage fails', () => {
    const original = localStorage.setItem;
    localStorage.setItem = () => {
      throw new Error('full');
    };
    expect(() => saveLocalRows('u1', '2026-12-12', [row])).not.toThrow();
    localStorage.setItem = original;
  });
});
