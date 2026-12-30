import { describe, expect, it } from 'vitest';
import { formatMoneyByCurrency } from '../money';

describe('formatMoneyByCurrency', () => {
  it('shows each currency on its own', () => {
    expect(formatMoneyByCurrency([{ currency: 'USD', amount: 1800 }, { currency: 'EUR', amount: 50 }], 'en-US')).toBe('$1,800.00 · €50.00');
  });

  it('shows a dash when nothing is owed, and survives an unknown currency', () => {
    expect(formatMoneyByCurrency([])).toBe('—');
    expect(formatMoneyByCurrency([{ currency: '??', amount: 5 }], 'en-US')).toBe('?? 5.00');
  });
});
