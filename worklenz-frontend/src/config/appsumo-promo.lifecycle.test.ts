import { describe, expect, it } from 'vitest';
import {
  beginLifecycleSelection,
  getPendingLifecycleSelection,
  settleLifecycleSelection,
} from './appsumo-promo.config';
import { hasBusinessFeatureAccess } from '@/utils/subscription-utils';

describe('lifecycle selection gate', () => {
  it('stays pending until the lifecycle host has chosen', async () => {
    beginLifecycleSelection();
    const pending = getPendingLifecycleSelection();
    expect(pending).not.toBeNull();
    settleLifecycleSelection();
    await expect(pending).resolves.toBeUndefined();
    expect(getPendingLifecycleSelection()).toBeNull();
  });

  it('ignores the cleanup of an older selection', () => {
    const settleFirst = beginLifecycleSelection();
    const settleSecond = beginLifecycleSelection();
    settleFirst();
    expect(getPendingLifecycleSelection()).not.toBeNull();
    settleSecond();
    expect(getPendingLifecycleSelection()).toBeNull();
  });
});

describe('Enterprise plan trial', () => {
  it.each([
    [86400000, true],
    [-86400000, false],
  ])('grants Business features only while running (%i ms)', (offset, expected) => {
    const session = {
      active_plan_trial: 'ENTERPRISE',
      subscription_type: 'ENTERPRISE_TRIAL',
      plan_trial_end_date: new Date(Date.now() + offset).toISOString(),
    } as any;
    expect(hasBusinessFeatureAccess(session)).toBe(expected);
  });
});
