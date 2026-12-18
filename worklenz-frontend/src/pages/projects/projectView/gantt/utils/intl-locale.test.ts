import { describe, expect, it } from 'vitest';
import { toIntlLocale } from './intl-locale';
import { formatStartDate } from '../components/gantt-task-list/task-list-cells';

describe('toIntlLocale', () => {
  it('maps zh_cn to zh-CN', () => {
    expect(toIntlLocale('zh_cn')).toBe('zh-CN');
  });

  it('normalises other underscore codes and leaves valid tags alone', () => {
    expect(toIntlLocale('pt_BR')).toBe('pt-BR');
    expect(toIntlLocale('en')).toBe('en');
    expect(toIntlLocale('de-DE')).toBe('de-DE');
  });

  it('returns undefined for empty or invalid codes', () => {
    expect(toIntlLocale('')).toBeUndefined();
    expect(toIntlLocale(undefined)).toBeUndefined();
    expect(toIntlLocale('!!')).toBeUndefined();
  });

  it('does not throw when formatting dates with the app code zh_cn', () => {
    const date = new Date(2026, 0, 6);
    const locale = toIntlLocale('zh_cn');
    expect(() => date.toLocaleDateString(locale, { day: 'numeric', month: 'short' })).not.toThrow();
    expect(() => formatStartDate({ start_date: date, end_date: null } as any, 'zh_cn')).not.toThrow();
  });
});
