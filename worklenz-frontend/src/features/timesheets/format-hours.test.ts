import { describe, expect, it } from 'vitest';
import { formatHours } from './format-hours';

describe('formatHours', () => {
  it.each([
    [0, '0'],
    [40 * 3600, '40'],
    [37.5 * 3600, '37.5'],
    [5400, '1.5'],
    [900, '0.25'],
    [26100, '7.25'],
    [-4 * 3600, '-4'],
    [3599, '1'],
    [60, '0.02'],
    [-1, '0'],
  ])('%i seconds is %s hours', (seconds, text) => {
    expect(formatHours(seconds)).toBe(text);
  });
});
