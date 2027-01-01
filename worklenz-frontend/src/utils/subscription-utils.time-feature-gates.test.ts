import { describe, expect, it } from 'vitest';
import { canUseLiveTimer, canUseTimeLogging } from './subscription-utils';
import type { ILocalSession } from '@/types/auth/local-session.types';

const session = (overrides: Partial<ILocalSession>) => overrides as ILocalSession;

const freeWithEntitlements = (features: string[], enforced: boolean) =>
  session({
    subscription_type: 'FREE',
    business_plan_override: true,
    entitlements: {
      tier: 'business',
      features,
      guest_limit: -1,
      seat_limit: -1,
      primary_source: 'override',
      enforced,
    },
  });

describe('time tracking feature gates', () => {
  it('honors enforced time logging and live timer entitlements despite a Free license key', () => {
    const entitled = freeWithEntitlements(['time_logging', 'live_timer'], true);

    expect(canUseTimeLogging(entitled)).toBe(true);
    expect(canUseLiveTimer(entitled)).toBe(true);
  });

  it('denies each time feature when enforced entitlements omit it', () => {
    const timeLoggingOnly = freeWithEntitlements(['time_logging'], true);
    const liveTimerOnly = freeWithEntitlements(['live_timer'], true);

    expect(canUseTimeLogging(timeLoggingOnly)).toBe(true);
    expect(canUseLiveTimer(timeLoggingOnly)).toBe(false);
    expect(canUseTimeLogging(liveTimerOnly)).toBe(false);
    expect(canUseLiveTimer(liveTimerOnly)).toBe(true);
  });

  it('keeps the legacy non-Free fallback while entitlement enforcement is off', () => {
    const freeWithUnresolvedOverride = freeWithEntitlements(['time_logging', 'live_timer'], false);

    expect(canUseTimeLogging(freeWithUnresolvedOverride)).toBe(false);
    expect(canUseLiveTimer(freeWithUnresolvedOverride)).toBe(false);
    expect(canUseTimeLogging(session({ subscription_type: 'PADDLE' }))).toBe(true);
    expect(canUseLiveTimer(session({ subscription_type: 'PADDLE' }))).toBe(true);
  });
});
