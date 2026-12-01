import { describe, expect, it } from 'vitest';
import { analyticsDisplayText, shortAnalyticsLabel } from './analytics-display-text';

describe('analyticsDisplayText', () => {
  it('decodes HTML entities from sanitized project names', () => {
    expect(analyticsDisplayText('&lt;&gt; myproject')).toBe('<> myproject');
    expect(analyticsDisplayText('Deasign &amp; Creation')).toBe('Deasign & Creation');
    expect(analyticsDisplayText('ABCD @#$%^&amp;*&lt;&gt;')).toBe('ABCD @#$%^&*<>');
  });

  it('returns empty string for nullish input', () => {
    expect(analyticsDisplayText(undefined)).toBe('');
    expect(analyticsDisplayText(null)).toBe('');
  });

  it('does not double-decode already-decoded literal entity text', () => {
    expect(analyticsDisplayText('&lt;limit&gt;')).toBe('<limit>');
    // Already decoded / literal entity text must stay as-is when passed again
    expect(analyticsDisplayText('<limit>')).toBe('<limit>');
  });
});

describe('shortAnalyticsLabel', () => {
  it('truncates without decoding so already-decoded labels stay intact', () => {
    expect(shortAnalyticsLabel('ABCD @#$%^&*<>', 14)).toBe('ABCD @#$%^&*<>');
    expect(shortAnalyticsLabel('Deasign & Creation', 10)).toBe('Deasign &…');
    expect(shortAnalyticsLabel('&lt;limit&gt;', 20)).toBe('&lt;limit&gt;');
  });
});
