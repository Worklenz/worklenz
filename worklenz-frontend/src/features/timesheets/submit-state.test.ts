import { describe, expect, it } from 'vitest';
import { formatDeadline, getSubmitState, transitionError } from './submit-state';

const H = 3600;
const state = (code: string | null, reported: number, status = 'open' as const) =>
  getSubmitState({
    status,
    requiredSeconds: 40 * H,
    reportedSeconds: reported * H,
    canSubmit: { allowed: code === null, code, message: code ? 'server message' : null },
  });

describe('getSubmitState', () => {
  it('lets a short week through and says how short it is', () => {
    expect(state(null, 30)).toMatchObject({
      blocked: false,
      hint: { key: 'submit.hint.short', values: { reported: '30', required: '40' } },
      tooltip: null,
    });
  });

  it('has no hint when the hours are exact', () => {
    expect(state(null, 40)).toEqual({ blocked: false, hint: null, tooltip: null });
  });

  it.each([
    ['OVER_REQUIRED', 44, 'submit.hint.over', { over: '4', required: '40' }],
    ['STRICT_SUBMIT_SHORT', 30, 'submit.hint.strict', { missing: '10' }],
    ['NOTHING_LOGGED', 0, 'submit.hint.nothing', undefined],
    ['TIMER_RUNNING', 30, 'submit.hint.timer', undefined],
  ])('blocks on %s', (code, reported, key, values) => {
    const result = state(code, reported);
    expect(result.blocked).toBe(true);
    expect(result.hint?.key).toBe(key);
    expect(result.hint?.values).toEqual(values);
    expect(result.tooltip).not.toBeNull();
  });

  it('falls back to the server message for an unknown code', () => {
    expect(state('SOMETHING_NEW', 30).tooltip?.defaultValue).toBe('server message');
  });

  it.each(['submitted', 'approved'])('blocks a %s week with a tooltip and no hint', status => {
    const result = state('INVALID_STATE', 40, status as 'open');
    expect(result).toMatchObject({ blocked: true, hint: null, tooltip: { key: `submit.tip.${status}` } });
  });
});

describe('transitionError', () => {
  it('words the known codes and has a fallback', () => {
    expect(transitionError({ data: { body: { code: 'STALE_VERSION' } } }).key).toBe('submit.errors.STALE_VERSION');
    expect(transitionError({ status: 500 }).key).toBe('submit.errors.generic');
  });
});

describe('formatDeadline', () => {
  it('keeps the wall clock of the member timezone', () => {
    expect(formatDeadline('2026-12-18T23:59:00+05:30')).toBe('Fri 18 Dec, 23:59');
  });
});
