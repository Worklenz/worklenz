const formatMoney = (amount: number, currency: string, locale?: string): string => {
  const options: Intl.NumberFormatOptions = { style: 'currency', currency };
  try {
    return new Intl.NumberFormat(locale, options).format(amount);
  } catch {
    // An unknown currency code should still show the number.
    return `${currency} ${amount.toFixed(2)}`;
  }
};

/** Amounts in different currencies side by side; they are never added together. A dash when nothing is owed. */
export const formatMoneyByCurrency = (
  rows: Array<{ currency: string; amount: number }>,
  locale?: string
): string => (rows.length === 0 ? '—' : rows.map(row => formatMoney(row.amount, row.currency, locale)).join(' · '));
