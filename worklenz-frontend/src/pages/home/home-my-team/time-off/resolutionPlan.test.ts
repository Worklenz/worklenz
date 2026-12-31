import { describe, expect, it } from 'vitest';
import type { AffectedTask } from '@/api/schedule/scheduleApi';
import { type Choices, chooseAction, initialChoices, isComplete, keepEverything, toResolutions, warningKinds } from './resolutionPlan';

const task = (id: string, extra: Partial<AffectedTask> = {}): AffectedTask =>
  ({
    task_id: id,
    assignee_ids: ['a', 'b'],
    total_needed_hours: 4,
    free_members: [
      { member_id: 'f1', enough: false },
      { member_id: 'f2', enough: true },
    ],
    suggested: { action: 'cover_by_coassignee' },
    disabled_actions: [],
    existing_resolution: null,
    locked: false,
    redistribute: null,
    ...extra,
  }) as unknown as AffectedTask;

describe('resolutionPlan', () => {
  it('starts from the suggestion and skips locked tasks', () => {
    const tasks = [task('t1'), task('t2', { suggested: { action: 'reassign', to_member_id: 'f2' } }), task('t3', { locked: true })];
    expect(initialChoices(tasks, 'approve')).toEqual({
      t1: { action: 'cover_by_coassignee', toMemberId: undefined },
      t2: { action: 'reassign', toMemberId: 'f2' },
    });
  });

  it('resolving keeps an earlier choice that still works, else the suggestion', () => {
    const ok = task('t1', { existing_resolution: { action: 'redistribute', to_member_id: null } });
    const stale = task('t2', {
      existing_resolution: { action: 'redistribute', to_member_id: null },
      disabled_actions: [{ action: 'redistribute', reason: 'no room' }],
    });
    const choices = initialChoices([ok, stale], 'resolve');
    expect(choices.t1.action).toBe('redistribute');
    expect(choices.t2.action).toBe('cover_by_coassignee');
  });

  it('a reassign defaults to the first free member', () => {
    const t = task('t1');
    expect(chooseAction(t, {}, 'reassign').t1).toEqual({ action: 'reassign', toMemberId: 'f1' });
  });

  it('builds the payload without locked tasks and only sends a target for reassign', () => {
    const tasks = [task('t1'), task('t2'), task('t3', { locked: true })];
    const choices: Choices = { t1: { action: 'reassign', toMemberId: 'f2' }, t2: { action: 'cover_by_coassignee' } };
    expect(toResolutions(tasks, choices)).toEqual([
      { task_id: 't1', action: 'reassign', to_member_id: 'f2' },
      { task_id: 't2', action: 'cover_by_coassignee' },
    ]);
    expect(keepEverything(tasks)).toEqual({ t1: { action: 'keep' }, t2: { action: 'keep' } });
  });

  it('warns without blocking', () => {
    expect(warningKinds(task('t', { assignee_ids: ['a'] }), { action: 'unassign' })).toContain('becomes_unassigned');
    expect(
      warningKinds(task('t', { redistribute: { available: true, fits: false, per_day: [] } }), { action: 'redistribute' })
    ).toContain('over_capacity');
    expect(warningKinds(task('t'), { action: 'reassign', toMemberId: 'f1' })).toContain('not_enough_time');
    expect(warningKinds(task('t'), { action: 'reassign', toMemberId: 'f2' })).toEqual([]);
    expect(warningKinds(task('t'), { action: 'keep' })).toContain('keeps_conflict');
  });

  it('is incomplete only while a reassign has no member', () => {
    const t = task('t1');
    expect(isComplete([t], { t1: { action: 'reassign' } })).toBe(false);
    expect(isComplete([t], { t1: { action: 'reassign', toMemberId: 'f1' } })).toBe(true);
  });
});
