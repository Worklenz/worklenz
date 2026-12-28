import { describe, expect, it } from 'vitest';
import { parseHours } from './parse-hours';

describe('parseHours', () => {
  it.each([
    ['2', 7200],
    ['1.5', 5400],
    ['1,5', 5400],
    ['.25', 900],
    ['1:30', 5400],
    ['0:45', 2700],
    ['  8 ', 28800],
    ['24', 86400],
    ['', 0],
    ['0', 0],
  ])('%j is %i seconds', (text, seconds) => {
    expect(parseHours(text)).toEqual({ ok: true, seconds });
  });

  it('treats null and undefined as a cleared cell', () => {
    expect(parseHours(null)).toEqual({ ok: true, seconds: 0 });
    expect(parseHours(undefined)).toEqual({ ok: true, seconds: 0 });
  });

  it('rounds to whole minutes', () => {
    expect(parseHours('0.333')).toEqual({ ok: true, seconds: 1200 });
  });

  it.each(['abc', '-1', '1:75', '1:2:3', '1.2.3', '1h'])('refuses %j', text => {
    expect(parseHours(text)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('refuses more than 24 hours', () => {
    expect(parseHours('24.5')).toEqual({ ok: false, reason: 'tooLarge' });
  });
});
