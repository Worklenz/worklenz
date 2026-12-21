import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CustomColumnUpgradePopover } from './CustomColumnUpgradePopover';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) => {
      let text = String(options?.defaultValue ?? _key);
      if (options) {
        for (const [k, v] of Object.entries(options)) {
          if (k !== 'defaultValue') {
            text = text.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
          }
        }
      }
      return text;
    },
  }),
}));

describe('CustomColumnUpgradePopover', () => {
  it('renders limit message and triggers onUpgrade when Upgrade Now is clicked', async () => {
    const user = userEvent.setup();
    const onUpgrade = vi.fn();

    render(
      <CustomColumnUpgradePopover open onUpgrade={onUpgrade}>
        <button type="button">Add</button>
      </CustomColumnUpgradePopover>
    );

    expect(screen.getByText('Custom Field Limit Reached')).toBeInTheDocument();
    expect(
      screen.getByText(
        'You have used all 3 custom fields available on your plan. Upgrade to add unlimited custom fields to your projects.'
      )
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Upgrade Now' }));
    expect(onUpgrade).toHaveBeenCalledTimes(1);
  });
});
